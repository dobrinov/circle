//! macOS integration: the `NSApplication` subclass CEF requires, the menu bar
//! (which is what makes Cmd+C/V/X/Z work in web content), the frameless
//! window's title-bar behavior (double-clicks, traffic lights that hide with the
//! sidebar), rounded page corners, and handling of links opened from other apps
//! when Circle is the default browser.

use crate::{
    controller::{self, Action, Cmd, PaletteMode},
    model::{Appearance, DevToolsDock},
    recorder::Format,
};
use cef::application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol};
use objc2::{
    AnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class,
    extern_methods, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool, Imp, NSObject, NSObjectProtocol, ProtocolObject, Sel},
    sel,
};
use objc2_app_kit::{
    NSApp, NSApplication, NSApplicationDelegate, NSApplicationTerminateReply, NSCursor,
    NSCursorFrameResizeDirections, NSCursorFrameResizePosition, NSDragOperation, NSDraggingContext,
    NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent, NSEventMask,
    NSEventModifierFlags, NSEventTrackingRunLoopMode, NSEventType, NSMenu, NSMenuItem,
    NSPasteboard, NSPasteboardTypePNG, NSRunningApplication, NSView, NSWindow, NSWindowButton,
    NSWindowSharingType, NSWindowStyleMask, NSWorkspace,
};
use objc2_core_foundation::{CFData, CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGColor, CGMutablePath};
use objc2_foundation::{NSArray, NSData, NSDate, NSNumber, NSString, NSURL, ns_string};
use objc2_quartz_core::{CALayer, CAShapeLayer, CATransaction, kCAFillRuleEvenOdd};
use std::{
    cell::{Cell, RefCell},
    ffi::c_void,
};

/// The frameless main window and the areas of it that act as a title bar
/// (the draggable regions, in top-left-origin window points).
struct Titlebar {
    window: Option<Retained<NSWindow>>,
    regions: Vec<cef::DraggableRegion>,
    /// The traffic lights live in the sidebar, so they hide with it.
    lights_hidden: bool,
}

thread_local! {
    static TITLEBAR: RefCell<Titlebar> = const {
        RefCell::new(Titlebar {
            window: None,
            regions: Vec::new(),
            lights_hidden: false,
        })
    };
}

const WINDOW_BUTTONS: [NSWindowButton; 3] = [
    NSWindowButton::CloseButton,
    NSWindowButton::MiniaturizeButton,
    NSWindowButton::ZoomButton,
];

fn ns_view(handle: *mut std::ffi::c_void) -> Option<&'static NSView> {
    // CEF window handles on macOS are NSView pointers owned by Chromium.
    unsafe { handle.cast::<NSView>().as_ref() }
}

pub fn set_titlebar_regions(window: &cef::Window, regions: Vec<cef::DraggableRegion>) {
    use cef::ImplWindow;
    let ns_window = ns_view(window.window_handle().cast()).and_then(|v| v.window());
    TITLEBAR.with(|t| {
        let mut t = t.borrow_mut();
        t.window = ns_window;
        t.regions = regions;
    });
}

fn set_lights_hidden(t: &mut Titlebar, hidden: bool) {
    if t.lights_hidden == hidden {
        return;
    }
    t.lights_hidden = hidden;
    if let Some(window) = &t.window {
        for kind in WINDOW_BUTTONS {
            if let Some(button) = window.standardWindowButton(kind) {
                button.setHidden(hidden);
            }
        }
    }
}

/// Forces the app's native appearance (menus, traffic lights) light or dark,
/// or lets it follow the system with `None`.
pub fn set_appearance(dark: Option<bool>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(class) = AnyClass::get(c"NSAppearance") else {
        return;
    };
    let app = NSApp(mtm);
    unsafe {
        let appearance: Option<Retained<AnyObject>> = match dark {
            Some(true) => msg_send![class, appearanceNamed: ns_string!("NSAppearanceNameDarkAqua")],
            Some(false) => msg_send![class, appearanceNamed: ns_string!("NSAppearanceNameAqua")],
            None => None,
        };
        let _: () = msg_send![&*app, setAppearance: appearance.as_deref()];
    }
}

thread_local! {
    /// The last key event a browser already turned into an action, the
    /// action, and when.
    static HANDLED_KEY: RefCell<Option<(usize, Action, std::time::Instant)>> = const { RefCell::new(None) };
}

/// Records that a browser handled this key event (an `NSEvent*`), so the
/// menu item with the same shortcut doesn't run the action again.
pub fn note_handled_key_event(event: *mut u8, action: Action) {
    HANDLED_KEY
        .with(|h| *h.borrow_mut() = Some((event as usize, action, std::time::Instant::now())));
}

/// Runs a menu item's action. Menu shortcuts are what make keys work when no
/// web view has keyboard focus; when one does, it has already acted on them.
fn menu_action(action: Action) {
    let handled = HANDLED_KEY.with(|h| *h.borrow());
    if let (Some((handled_event, handled_action, at)), Some(mtm)) =
        (handled, MainThreadMarker::new())
    {
        let same_event = NSApp(mtm).currentEvent().is_some_and(|event| {
            event.r#type() == NSEventType::KeyDown
                && std::ptr::eq(
                    &*event as *const NSEvent as *const u8,
                    handled_event as *const u8,
                )
        });
        // Belt and braces: the same action from a key a moment ago.
        let just_ran = handled_action == action && at.elapsed().as_millis() < 150;
        if same_event || just_ran {
            return;
        }
    }
    controller::dispatch(Cmd::Action(action));
}

/// Keeps the window out of screen recordings, screen sharing and
/// screenshots (while a private space shows).
pub fn set_capture_hidden(window: &cef::Window, hidden: bool) {
    use cef::ImplWindow;
    if let Some(ns_window) = ns_view(window.window_handle().cast()).and_then(|v| v.window()) {
        ns_window.setSharingType(if hidden {
            NSWindowSharingType::None
        } else {
            NSWindowSharingType::ReadOnly
        });
    }
}

/// The same for a window over the main one, such as the command bar or the
/// sidebar peeking out: they are windows of their own to macOS.
pub fn set_overlay_capture_hidden(browser: &cef::Browser, hidden: bool) {
    use cef::{ImplBrowser, ImplBrowserHost};
    let window = browser
        .host()
        .and_then(|h| ns_view(h.window_handle().cast()))
        .and_then(|view| view.window());
    if let Some(window) = window {
        window.setSharingType(if hidden {
            NSWindowSharingType::None
        } else {
            NSWindowSharingType::ReadOnly
        });
    }
}

pub fn set_traffic_lights_hidden(hidden: bool) {
    TITLEBAR.with(|t| set_lights_hidden(&mut t.borrow_mut(), hidden));
}

/// The same for the top corners only.
pub fn round_browser_window_top(browser: &cef::Browser, radius: f64) {
    use cef::{ImplBrowser, ImplBrowserHost};
    if let Some(view) = browser
        .host()
        .and_then(|h| ns_view(h.window_handle().cast()))
    {
        view.setWantsLayer(true);
        // Which end of the layer is up depends on the view it belongs to.
        let flipped = view.layer().is_some_and(|l| l.contentsAreFlipped());
        round_view(view, radius, if flipped { 1 | 2 } else { 4 | 8 });
    }
}

/// CACornerMask bits for the left-hand corners, and for all four.
pub const LEFT_CORNERS: usize = 1 | 4;
pub const ALL_CORNERS: usize = 15;

fn round_view(view: &NSView, radius: f64, corners: usize) {
    view.setWantsLayer(true);
    unsafe {
        let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
        if let Some(layer) = layer {
            let _: () = msg_send![&*layer, setCornerRadius: radius];
            let _: () = msg_send![&*layer, setMaskedCorners: corners];
            let _: () = msg_send![&*layer, setMasksToBounds: Bool::YES];
            let _: () = msg_send![&*layer, setCornerCurve: ns_string!("continuous")];
        }
    }
}

/// Rounds the given corners of the window hosting `browser`. Used for the
/// command bar and the peek sidebar, which live in their own overlay windows.
pub fn round_browser_window(browser: &cef::Browser, radius: f64, corners: usize) {
    use cef::{ImplBrowser, ImplBrowserHost};
    // For browsers hosted in CEF Views this is the hosting window's content view.
    if let Some(view) = browser
        .host()
        .and_then(|h| ns_view(h.window_handle().cast()))
    {
        round_view(view, radius, corners);
    }
}

define_class!(
    /// Says what may happen to a downloaded file dragged out of Circle: it is
    /// copied, so the one in Downloads stays where the list says it is.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    struct FileDragSource;

    unsafe impl NSObjectProtocol for FileDragSource {}

    unsafe impl NSDraggingSource for FileDragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation_mask(
            &self,
            _session: &NSDraggingSession,
            _context: NSDraggingContext,
        ) -> NSDragOperation {
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(
            &self,
            _session: &NSDraggingSession,
            _point: CGPoint,
            _operation: NSDragOperation,
        ) {
            // Later, as this runs in the source being released.
            crate::remote::run_on_ui(|| FILE_DRAG.with(|drag| *drag.borrow_mut() = None));
        }
    }
);

thread_local! {
    /// The drag that is running: AppKit throws if another one starts.
    static FILE_DRAG: RefCell<Option<Retained<FileDragSource>>> = const { RefCell::new(None) };
}

/// Starts dragging a file from under the pointer, out of `browser`'s view, to
/// Finder, another app or a web page.
pub fn drag_file(browser: &cef::Browser, path: &std::path::Path) {
    use cef::{ImplBrowser, ImplBrowserHost};
    const ICON: f64 = 48.0;
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    // The page's message takes a moment: the button may be up again.
    // The page may also have asked twice before the first drag took over.
    if NSEvent::pressedMouseButtons() & 1 == 0 || FILE_DRAG.with(|drag| drag.borrow().is_some()) {
        return;
    }
    let Some(view) = browser
        .host()
        .and_then(|h| ns_view(h.window_handle().cast()))
    else {
        return;
    };
    let Some(window) = view.window() else {
        return;
    };
    let pointer = window.mouseLocationOutsideOfEventStream();
    let Some(event) = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDragged,
        pointer,
        NSEventModifierFlags::empty(),
        0.0,
        window.windowNumber(),
        None,
        0,
        1,
        1.0,
    ) else {
        return;
    };
    let path = NSString::from_str(&path.to_string_lossy());
    let url = NSURL::fileURLWithPath(&path);
    let item = NSDraggingItem::initWithPasteboardWriter(
        NSDraggingItem::alloc(),
        ProtocolObject::from_ref(&*url),
    );
    let at = view.convertPoint_fromView(pointer, None);
    let frame = CGRect::new(
        CGPoint::new(at.x - ICON / 2.0, at.y - ICON / 2.0),
        CGSize::new(ICON, ICON),
    );
    let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
    unsafe { item.setDraggingFrame_contents(frame, Some(&icon)) };

    let source = FileDragSource::alloc(mtm).set_ivars(());
    let source: Retained<FileDragSource> = unsafe { msg_send![super(source), init] };
    FILE_DRAG.with(|drag| *drag.borrow_mut() = Some(source.clone()));
    view.beginDraggingSessionWithItems_event_source(
        &NSArray::from_retained_slice(&[item]),
        &event,
        ProtocolObject::from_ref(&*source),
    );
}

/// Puts a PNG on the (just cleared) clipboard.
pub fn copy_png(png: &[u8]) {
    let data = NSData::with_bytes(png);
    unsafe {
        NSPasteboard::generalPasteboard().setData_forType(Some(&data), NSPasteboardTypePNG);
    }
}

#[link(name = "CoreLocation", kind = "framework")]
unsafe extern "C" {}

/// Asks macOS to let Circle use the location, if it hasn't been asked yet.
/// Chrome does this for itself; Chromium leaves it to the app, and until then
/// websites get no location. False when the answer was no.
pub fn ask_for_location() -> bool {
    // CLAuthorizationStatus
    const NOT_DETERMINED: i32 = 0;
    const RESTRICTED: i32 = 1;
    const DENIED: i32 = 2;
    thread_local! {
        /// Kept, or the question would go away with it.
        static MANAGER: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }
    MANAGER.with(|manager| {
        let mut manager = manager.borrow_mut();
        if manager.is_none() {
            *manager =
                AnyClass::get(c"CLLocationManager").map(|class| unsafe { msg_send![class, new] });
        }
        let Some(manager) = &*manager else {
            return true;
        };
        let status: i32 = unsafe { msg_send![&**manager, authorizationStatus] };
        if status == NOT_DETERMINED {
            let _: () = unsafe { msg_send![&**manager, requestWhenInUseAuthorization] };
        }
        status != RESTRICTED && status != DENIED
    })
}

#[link(name = "SecurityInterface", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    /// A new `SecCertificateRef`, or null when `data` isn't a certificate.
    fn SecCertificateCreateWithData(allocator: *const c_void, data: &CFData) -> *mut AnyObject;
}

/// Opens the system's certificate window, as a sheet, for a site's
/// certificate followed by the ones that vouch for it (DER encoded).
pub fn show_certificate(chain: &[Vec<u8>]) {
    // Core Foundation objects are Objective-C objects too.
    let certificates: Vec<Retained<AnyObject>> = chain
        .iter()
        .filter_map(|der| {
            let data = CFData::from_bytes(der);
            unsafe { Retained::from_raw(SecCertificateCreateWithData(std::ptr::null(), &data)) }
        })
        .collect();
    let Some(window) = TITLEBAR.with(|t| t.borrow().window.clone()) else {
        return;
    };
    // One at a time: AppKit would queue another sheet behind the first.
    if certificates.is_empty() || window.attachedSheet().is_some() {
        return;
    }
    let certificates = NSArray::from_retained_slice(&certificates);
    let Some(class) = AnyClass::get(c"SFCertificatePanel") else {
        return;
    };
    unsafe {
        let panel: Retained<AnyObject> = msg_send![class, sharedCertificatePanel];
        let _: () = msg_send![
            &*panel,
            beginSheetForWindow: &*window,
            modalDelegate: None::<&AnyObject>,
            didEndSelector: None::<Sel>,
            contextInfo: std::ptr::null_mut::<c_void>(),
            certificates: &*certificates,
            showGroup: true
        ];
    }
}

/// The frame-colored ring around one page, which rounds its corners, and the
/// stripes drawn over the ring when the page comes from a dev server.
struct PageRing {
    ring: Retained<CALayer>,
    stripes: Retained<CAShapeLayer>,
    stripes_mask: Retained<CAShapeLayer>,
}

thread_local! {
    static CORNER_RINGS: RefCell<Vec<PageRing>> = const { RefCell::new(Vec::new()) };
}

fn cg_color(argb: u32) -> CFRetained<CGColor> {
    let channel = |shift: u32| ((argb >> shift) & 0xFF) as f64 / 255.0;
    CGColor::new_srgb(channel(16), channel(8), channel(0), channel(24))
}

/// How wide each diagonal stripe is, measured along an edge.
const STRIPE: f64 = 6.0;

/// Where a box's first stripe starts, left of the box. Stripes are laid out
/// from the window's corner, not the box's, so they stay put while the box
/// moves or resizes (as when the sidebar opens).
fn first_stripe(origin: CGPoint, height: f64) -> f64 {
    -height - (origin.x - origin.y - height).rem_euclid(2.0 * STRIPE)
}

/// Diagonal stripes covering a box of `size` at `origin` in the window.
fn stripes_path(origin: CGPoint, size: CGSize) -> CFRetained<CGMutablePath> {
    let (width, height) = (size.width, size.height);
    let path = CGMutablePath::new();
    let mut x = first_stripe(origin, height);
    while x < width {
        unsafe {
            CGMutablePath::move_to_point(Some(&path), std::ptr::null(), x, 0.0);
            CGMutablePath::add_line_to_point(Some(&path), std::ptr::null(), x + STRIPE, 0.0);
            CGMutablePath::add_line_to_point(
                Some(&path),
                std::ptr::null(),
                x + STRIPE + height,
                height,
            );
            CGMutablePath::add_line_to_point(Some(&path), std::ptr::null(), x + height, height);
        }
        CGMutablePath::close_subpath(Some(&path));
        x += 2.0 * STRIPE;
    }
    path
}

/// The band between a page and the ring around it: the ring's outer
/// rectangle, with a radius per corner, minus the page's rounded one (filled
/// even-odd).
fn band_path(
    width: f64,
    height: f64,
    gap: f64,
    radius: f64,
    outer: [f64; 4],
) -> CFRetained<CGMutablePath> {
    let path = CGMutablePath::new();
    let inner = CGRect::new(
        CGPoint::new(gap, gap),
        CGSize::new(width - 2.0 * gap, height - 2.0 * gap),
    );
    let corners = ring_corners(CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width, height),
    ));
    unsafe {
        CGMutablePath::move_to_point(Some(&path), std::ptr::null(), width / 2.0, 0.0);
        for i in 0..4 {
            let (corner, next) = (corners[i], corners[(i + 1) % 4]);
            CGMutablePath::add_arc_to_point(
                Some(&path),
                std::ptr::null(),
                corner.x,
                corner.y,
                (corner.x + next.x) / 2.0,
                (corner.y + next.y) / 2.0,
                outer[i],
            );
        }
        CGMutablePath::close_subpath(Some(&path));
        CGMutablePath::add_rounded_rect(Some(&path), std::ptr::null(), inner, radius, radius);
    }
    path
}

/// A box's corners, in the order `band_path` goes around them.
fn ring_corners(frame: CGRect) -> [CGPoint; 4] {
    let (x, y) = (frame.origin.x, frame.origin.y);
    let (right, top) = (x + frame.size.width, y + frame.size.height);
    [
        CGPoint::new(right, y),
        CGPoint::new(right, top),
        CGPoint::new(x, top),
        CGPoint::new(x, y),
    ]
}

/// The outer radius of each corner of ring `index`: square where another ring
/// carries on, so the stripes have no notch between two pages.
fn outer_radii(frames: &[CGRect], index: usize, radius: f64) -> [f64; 4] {
    ring_corners(frames[index]).map(|corner| {
        let shared = frames.iter().enumerate().any(|(other, frame)| {
            let [_, max, _, min] = ring_corners(*frame);
            other != index
                && (min.x..=max.x).contains(&corner.x)
                && (min.y..=max.y).contains(&corner.y)
        });
        if shared { 0.0 } else { radius }
    })
}

/// Gives the visible pages rounded corners, and pages flagged `true` (from a
/// local dev server) a striped frame.
pub fn set_page_corners(
    window: &cef::Window,
    pages: &[(cef::Rect, bool)],
    gap: f64,
    radius: f64,
    argb: u32,
    stripes_argb: u32,
) {
    use cef::ImplWindow;
    let Some(content) = ns_view(window.window_handle().cast()) else {
        return;
    };
    let Some(root) = content.layer() else {
        return;
    };
    let height = content.frame().size.height;
    let flipped = root.isGeometryFlipped();
    let color = cg_color(argb | 0xFF00_0000);
    let stripes_color = cg_color(stripes_argb | 0xFF00_0000);
    let show = gap > 0.0 && radius > 0.0;

    CATransaction::begin();
    CATransaction::setDisableActions(true);
    CORNER_RINGS.with(|rings| {
        let mut rings = rings.borrow_mut();
        let wanted = if show { pages.len() } else { 0 };
        while rings.len() > wanted {
            let gone = rings.pop().unwrap();
            gone.ring.removeFromSuperlayer();
            gone.stripes.removeFromSuperlayer();
        }
        while rings.len() < wanted {
            let ring = CALayer::new();
            // Above the compositor's layer, which holds all web content.
            ring.setZPosition(1000.0);
            let stripes = CAShapeLayer::new();
            let stripes_mask = CAShapeLayer::new();
            stripes_mask.setFillRule(unsafe { kCAFillRuleEvenOdd });
            unsafe { stripes.setMask(Some(&stripes_mask)) };
            // A sibling above the ring: a layer's border covers its sublayers.
            stripes.setZPosition(1001.0);
            root.addSublayer(&ring);
            root.addSublayer(&stripes);
            rings.push(PageRing {
                ring,
                stripes,
                stripes_mask,
            });
        }
        let frames: Vec<CGRect> = pages
            .iter()
            .map(|(page, _)| {
                let (w, h) = (
                    page.width as f64 + 2.0 * gap,
                    page.height as f64 + 2.0 * gap,
                );
                let top = page.y as f64 - gap;
                let y = if flipped { top } else { height - top - h };
                CGRect::new(CGPoint::new(page.x as f64 - gap, y), CGSize::new(w, h))
            })
            .collect();
        for (index, (page_ring, (_, local))) in rings.iter().zip(pages).enumerate() {
            let PageRing {
                ring,
                stripes,
                stripes_mask,
            } = page_ring;
            let frame = frames[index];
            let (w, h) = (frame.size.width, frame.size.height);
            ring.setFrame(frame);
            ring.setBorderWidth(gap);
            ring.setCornerRadius(radius + gap);
            ring.setBorderColor(Some(&color));

            stripes.setHidden(!local);
            if *local {
                let bounds = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w, h));
                stripes.setFrame(frame);
                stripes.setPath(Some(&stripes_path(frame.origin, frame.size)));
                stripes.setFillColor(Some(&stripes_color));
                stripes_mask.setFrame(bounds);
                stripes_mask.setPath(Some(&band_path(
                    w,
                    h,
                    gap,
                    radius,
                    outer_radii(&frames, index, radius + gap),
                )));
            }
        }
    });
    CATransaction::commit();
}

/// How close to an edge (points) the pointer must be to resize the window,
/// and how far along an edge a corner reaches.
const RESIZE_EDGE: f64 = 5.0;
const RESIZE_CORNER: f64 = 14.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Edges {
    left: bool,
    right: bool,
    top: bool,
    bottom: bool,
}

/// What a point in the main window's chrome does.
enum ChromeHit {
    Resize(Edges),
    Drag,
    /// The rest of the frame around the page.
    Frame,
}

thread_local! {
    /// Whether we last set a resize cursor, so it can be reset when leaving the edge.
    static RESIZE_CURSOR_SHOWN: Cell<bool> = const { Cell::new(false) };
}

/// Which window edges a point (window coordinates, bottom-left origin) is on.
fn resize_edges(window: &NSWindow, x: f64, y: f64) -> Option<Edges> {
    let size = window.frame().size;
    let near = |d: f64| (0.0..=RESIZE_EDGE).contains(&d);
    let corner = |d: f64| (0.0..=RESIZE_CORNER).contains(&d);
    let (from_left, from_right) = (x, size.width - x);
    let (from_bottom, from_top) = (y, size.height - y);
    let horizontal = near(from_left) || near(from_right);
    let vertical = near(from_bottom) || near(from_top);
    if !horizontal && !vertical {
        return None;
    }
    // Near a corner, either edge grabs both directions.
    Some(Edges {
        left: near(from_left) || (vertical && corner(from_left)),
        right: near(from_right) || (vertical && corner(from_right)),
        top: near(from_top) || (horizontal && corner(from_top)),
        bottom: near(from_bottom) || (horizontal && corner(from_bottom)),
    })
}

fn is_full_screen(window: &NSWindow) -> bool {
    window.styleMask().contains(NSWindowStyleMask::FullScreen)
}

/// The main window, if `event` belongs to it.
fn main_window_for(event: &NSEvent) -> Option<Retained<NSWindow>> {
    let mtm = MainThreadMarker::new()?;
    let window = event.window(mtm)?;
    let is_main = TITLEBAR.with(|t| {
        t.borrow()
            .window
            .as_ref()
            .is_some_and(|w| std::ptr::eq(&**w, &*window))
    });
    is_main.then_some(window)
}

/// Classifies a point in the main window: an edge to resize, a draggable
/// area, or neither. The traffic-light buttons are left alone.
fn chrome_hit(window: &NSWindow, event: &NSEvent) -> Option<ChromeHit> {
    let point = event.locationInWindow();
    for kind in WINDOW_BUTTONS {
        if let Some(button) = window.standardWindowButton(kind) {
            if button.isHidden() {
                continue;
            }
            let frame = button.convertRect_toView(button.bounds(), None);
            let inside = point.x >= frame.origin.x
                && point.x <= frame.origin.x + frame.size.width
                && point.y >= frame.origin.y
                && point.y <= frame.origin.y + frame.size.height;
            if inside {
                return None;
            }
        }
    }
    if let Some(edges) = resize_edges(window, point.x, point.y) {
        return Some(ChromeHit::Resize(edges));
    }
    let size = window.contentView()?.frame().size;
    let draggable =
        TITLEBAR.with(|t| in_drag_region(&t.borrow().regions, point.x, size.height - point.y));
    if draggable {
        return Some(ChromeHit::Drag);
    }
    let gap = f64::from(controller::GAP);
    let on_frame =
        point.x < gap || point.y < gap || point.x > size.width - gap || point.y > size.height - gap;
    on_frame.then_some(ChromeHit::Frame)
}

/// Moves and resizes the frameless main window ourselves rather than relying
/// on Chromium's hit-testing: a press in a draggable area starts a native
/// window drag, and a press on an edge resizes. A double-click anywhere on the
/// frame makes the window fill the screen, or puts it back as it was. Returns
/// true if the event was consumed.
fn handle_window_chrome(event: &NSEvent) -> bool {
    if event.r#type() != NSEventType::LeftMouseDown {
        return false;
    }
    let Some(window) = main_window_for(event) else {
        return false;
    };
    // A page showing a video in full screen has no frame around it.
    if TITLEBAR.with(|t| t.borrow().regions.is_empty()) {
        return false;
    }
    let Some(hit) = chrome_hit(&window, event) else {
        return false;
    };
    if event.clickCount() == 2 {
        if is_full_screen(&window) {
            controller::dispatch(Cmd::Action(Action::Fullscreen));
        } else {
            window.zoom(None);
        }
        return true;
    }
    match hit {
        // It can't be moved or resized.
        _ if is_full_screen(&window) => false,
        ChromeHit::Resize(edges) => {
            track_resize(&window, edges);
            true
        }
        ChromeHit::Drag => {
            window.performWindowDragWithEvent(event);
            true
        }
        ChromeHit::Frame => false,
    }
}

/// Whether Circle is the app in front.
pub fn is_active() -> bool {
    MainThreadMarker::new().is_some_and(|mtm| NSApp(mtm).isActive())
}

/// The name of the app that opens `url`, if there is one.
pub fn app_for_url(url: &str) -> Option<String> {
    let url = NSURL::URLWithString(&NSString::from_str(url))?;
    let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url)?;
    let path = app.path()?.to_string();
    Some(
        std::path::Path::new(&path)
            .file_stem()?
            .to_string_lossy()
            .into_owned(),
    )
}

/// Removes the copies of the app that Chromium made for earlier versions of
/// Circle and left behind when they crashed or were killed (Circle no longer
/// has it make any, see `CircleApp`). Leaves them alone while another Circle
/// runs, as it may be an earlier version using one.
pub fn remove_app_copies() {
    let Some(id) = objc2_foundation::NSBundle::mainBundle().bundleIdentifier() else {
        return;
    };
    if NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).count() > 1 {
        return;
    }
    let Some(dir) = app_copies_dir(&id.to_string()) else {
        return;
    };
    // There can be many gigabytes of them.
    std::thread::spawn(move || {
        if let Err(err) = std::fs::remove_dir_all(&dir)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("circle: couldn't remove {}: {err}", dir.display());
        }
    });
}

/// Where Chromium puts them: `X`, next to the person's temporary directory `T`.
fn app_copies_dir(bundle_id: &str) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buf = [0u8; libc::PATH_MAX as usize];
    // Not `temp_dir()`, which `TMPDIR` can point anywhere.
    let len = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buf.as_mut_ptr().cast(),
            buf.len(),
        )
    };
    if bundle_id.is_empty() || len == 0 || len > buf.len() {
        return None;
    }
    let temp = std::path::Path::new(std::ffi::OsStr::from_bytes(&buf[..len - 1]));
    Some(
        temp.parent()?
            .join("X")
            .join(format!("{bundle_id}.code_sign_clone")),
    )
}

/// Whether links open in this app; `None` when it isn't a packaged app.
pub fn is_default_browser() -> Option<bool> {
    let own = objc2_foundation::NSBundle::mainBundle();
    let id = own.bundleIdentifier()?;
    let url = NSURL::URLWithString(ns_string!("https://example.com"))?;
    let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url);
    let app = app.and_then(|app| objc2_foundation::NSBundle::bundleWithURL(&app));
    Some(app.and_then(|app| app.bundleIdentifier()) == Some(id))
}

/// Asks macOS to open links in this app; it asks the person.
pub fn become_default_browser() {
    let app = objc2_foundation::NSBundle::mainBundle().bundleURL();
    // This covers https and web pages too.
    NSWorkspace::sharedWorkspace()
        .setDefaultApplicationAtURL_toOpenURLsWithScheme_completionHandler(
            &app,
            ns_string!("http"),
            None,
        );
}

/// Opens `url` in the app registered for it.
pub fn open_url(url: &str) -> bool {
    NSURL::URLWithString(&NSString::from_str(url))
        .is_some_and(|url| NSWorkspace::sharedWorkspace().openURL(&url))
}

/// Gives an overlay (the split handle, the sidebar peeking out) the keyboard
/// before a press on it. Otherwise that press is spent on it: with the
/// keyboard in a page, the first drag of the split handle did nothing.
fn focus_pressed_overlay(event: &NSEvent) {
    if event.r#type() != NSEventType::LeftMouseDown {
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    // A click that brings Circle to the front does only that, as elsewhere.
    if !NSApp(mtm).isActive() {
        return;
    }
    if let Some(window) = event.window(mtm)
        && window.parentWindow().is_some()
        && window.canBecomeKeyWindow()
        && !window.isKeyWindow()
    {
        window.makeKeyWindow();
    }
}

/// Lets overlays (the sidebar peeking out, say) follow the pointer while the
/// keyboard is elsewhere. Chromium ignores the pointer moving over a window
/// that isn't active, and tells its page that the pointer left: the sidebar
/// folded away from under it. (Not while a debugger is attached to the page,
/// so a test over DevTools doesn't show this.)
fn track_pointer_in_overlays() {
    /// Chromium's `AcceptMouseEvents`.
    const WHEN_IN_ACTIVE_WINDOW: usize = 0;
    const ALWAYS: usize = 2;
    unsafe extern "C-unwind" fn accepts_mouse_events(view: &NSView, _: Sel) -> usize {
        if view.window().is_some_and(|w| w.parentWindow().is_some()) {
            ALWAYS
        } else {
            WHEN_IN_ACTIVE_WINDOW
        }
    }
    // By default this follows from the above, but a click that brings Circle
    // to the front should do only that.
    unsafe extern "C-unwind" fn accepts_first_mouse(
        _: &NSView,
        _: Sel,
        _event: *mut AnyObject,
    ) -> Bool {
        Bool::NO
    }
    let Some(class) = AnyClass::get(c"RenderWidgetHostViewCocoa") else {
        return;
    };
    let methods = [
        (
            sel!(acceptsMouseEventsOption),
            accepts_mouse_events as unsafe extern "C-unwind" fn(&'static NSView, Sel) -> usize
                as *const c_void,
        ),
        (
            sel!(acceptsFirstMouse:),
            accepts_first_mouse
                as unsafe extern "C-unwind" fn(&'static NSView, Sel, *mut AnyObject) -> Bool
                as *const c_void,
        ),
    ];
    for (name, imp) in methods {
        if let Some(method) = class.instance_method(name) {
            // SAFETY: both have the signatures of the methods they replace.
            unsafe { method.set_implementation(std::mem::transmute::<*const c_void, Imp>(imp)) };
        }
    }
}

/// Follows the pointer until the button is released, resizing from `edges`.
fn track_resize(window: &NSWindow, edges: Edges) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let app = NSApp(mtm);
    let start = NSEvent::mouseLocation();
    let initial = window.frame();
    let min = window.minSize();
    let until = NSDate::distantFuture();
    let mask = NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp;
    loop {
        let Some(next) = app.nextEventMatchingMask_untilDate_inMode_dequeue(
            mask,
            Some(&until),
            unsafe { NSEventTrackingRunLoopMode },
            true,
        ) else {
            break;
        };
        let now = NSEvent::mouseLocation();
        let (dx, dy) = (now.x - start.x, now.y - start.y);
        let mut frame = initial;
        // Screen coordinates have a bottom-left origin.
        if edges.right {
            frame.size.width = (initial.size.width + dx).max(min.width);
        }
        if edges.left {
            frame.size.width = (initial.size.width - dx).max(min.width);
            frame.origin.x = initial.origin.x + initial.size.width - frame.size.width;
        }
        if edges.top {
            frame.size.height = (initial.size.height + dy).max(min.height);
        }
        if edges.bottom {
            frame.size.height = (initial.size.height - dy).max(min.height);
            frame.origin.y = initial.origin.y + initial.size.height - frame.size.height;
        }
        window.setFrame_display(frame, true);
        if next.r#type() == NSEventType::LeftMouseUp {
            break;
        }
    }
}

// The classic cursors are deprecated but are all macOS 12–14 offer.
#[allow(deprecated)]
fn resize_cursor(edges: Edges) -> Retained<NSCursor> {
    use NSCursorFrameResizePosition as P;
    let position = match (edges.top, edges.bottom, edges.left, edges.right) {
        (true, _, true, _) => P::TopLeft,
        (true, _, _, true) => P::TopRight,
        (_, true, true, _) => P::BottomLeft,
        (_, true, _, true) => P::BottomRight,
        (true, ..) => P::Top,
        (_, true, ..) => P::Bottom,
        (_, _, true, _) => P::Left,
        _ => P::Right,
    };
    if objc2::available!(macos = 15.0) {
        NSCursor::frameResizeCursorFromPosition_inDirections(
            position,
            NSCursorFrameResizeDirections::All,
        )
    } else if edges.left || edges.right {
        NSCursor::resizeLeftRightCursor()
    } else {
        NSCursor::resizeUpDownCursor()
    }
}

/// Shows a resize cursor over the window's edges. Runs after the event was
/// dispatched so it wins over the cursor the web page asked for.
fn update_resize_cursor(event: &NSEvent) {
    if event.r#type() != NSEventType::MouseMoved {
        return;
    }
    let edges = main_window_for(event).and_then(|window| {
        if is_full_screen(&window) {
            return None;
        }
        let point = event.locationInWindow();
        resize_edges(&window, point.x, point.y)
    });
    match edges {
        Some(edges) => {
            resize_cursor(edges).set();
            RESIZE_CURSOR_SHOWN.set(true);
        }
        None if RESIZE_CURSOR_SHOWN.replace(false) => NSCursor::arrowCursor().set(),
        None => {}
    }
}

/// Whether a point (top-left-origin window coordinates) is draggable. Later
/// regions override earlier ones, matching Chromium.
fn in_drag_region(regions: &[cef::DraggableRegion], x: f64, y: f64) -> bool {
    let mut draggable = false;
    for region in regions {
        let b = &region.bounds;
        if x >= b.x as f64
            && x < (b.x + b.width) as f64
            && y >= b.y as f64
            && y < (b.y + b.height) as f64
        {
            draggable = region.draggable != 0;
        }
    }
    draggable
}

#[derive(Default)]
pub struct CircleApplicationIvars {
    handling_send_event: Cell<Bool>,
}

define_class!(
    /// `NSApplication` subclass implementing the protocols CEF expects.
    #[unsafe(super(NSApplication))]
    #[ivars = CircleApplicationIvars]
    pub struct CircleApplication;

    impl CircleApplication {
        #[unsafe(method(sendEvent:))]
        unsafe fn send_event(&self, event: &NSEvent) {
            if handle_window_chrome(event) {
                return;
            }
            focus_pressed_overlay(event);
            let was_sending = self.ivars().handling_send_event.replace(Bool::YES);
            let _: () = unsafe { msg_send![super(self), sendEvent: event] };
            self.ivars().handling_send_event.set(was_sending);
            update_resize_cursor(event);
        }

        /// Chromium must leave the run loop to shut down cleanly, so quitting
        /// closes the window instead of calling `exit()`.
        #[unsafe(method(terminate:))]
        unsafe fn terminate(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Quit);
        }

        /// Chromium calls this when someone chooses to stay on a page that
        /// asks before it is left, whether or not Circle was quitting.
        #[unsafe(method(cancelTerminate:))]
        unsafe fn cancel_terminate(&self, _sender: Option<&AnyObject>) {
            controller::cancel_close();
        }

        /// VoiceOver sets the first of these when it starts, and apps that
        /// look into other apps' windows the second. Describing every page to
        /// them costs time, so Chromium only does it once it's asked to.
        #[unsafe(method(accessibilitySetValue:forAttribute:))]
        unsafe fn accessibility_set_value(
            &self,
            value: Option<&AnyObject>,
            attribute: &NSString,
        ) {
            let voice_over = attribute.isEqualToString(ns_string!("AXEnhancedUserInterface"));
            if voice_over || attribute.isEqualToString(ns_string!("AXManualAccessibility")) {
                let on = value.and_then(|v| v.downcast_ref::<NSNumber>());
                if on.is_some_and(|v| v.boolValue()) {
                    controller::dispatch(controller::Cmd::Accessibility { voice_over });
                }
            }
            let _: () = unsafe {
                msg_send![super(self), accessibilitySetValue: value, forAttribute: attribute]
            };
        }
    }

    unsafe impl CrAppControlProtocol for CircleApplication {
        #[unsafe(method(setHandlingSendEvent:))]
        unsafe fn _set_handling_send_event(&self, handling_send_event: Bool) {
            self.ivars().handling_send_event.set(handling_send_event);
        }
    }

    unsafe impl CrAppProtocol for CircleApplication {
        #[unsafe(method(isHandlingSendEvent))]
        unsafe fn _is_handling_send_event(&self) -> Bool {
            self.ivars().handling_send_event.get()
        }
    }

    unsafe impl CefAppProtocol for CircleApplication {}
);

impl CircleApplication {
    extern_methods! {
        #[unsafe(method(sharedApplication))]
        fn shared_application() -> Retained<Self>;
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    pub struct CircleAppDelegate;

    unsafe impl NSObjectProtocol for CircleAppDelegate {}

    /// Menu bar actions; they reach the delegate through the responder chain.
    impl CircleAppDelegate {
        #[unsafe(method(circleToggleSidebar:))]
        fn toggle_sidebar(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ToggleSidebar);
        }

        #[unsafe(method(circleOpenLocation:))]
        fn open_location(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::OpenPalette(PaletteMode::Edit));
        }

        #[unsafe(method(circlePrivateSpace:))]
        fn private_space(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::PrivateSpace);
        }

        #[unsafe(method(circleEndPrivate:))]
        fn end_private(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::EndPrivate);
        }

        #[unsafe(method(circleCloseTab:))]
        fn close_tab(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::CloseTab);
        }

        #[unsafe(method(circleReopenClosed:))]
        fn reopen_closed(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ReopenClosed);
        }

        #[unsafe(method(circleCommandBar:))]
        fn command_bar(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::OpenPalette(PaletteMode::NewTab));
        }

        #[unsafe(method(circleSpotlight:))]
        fn spotlight(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::OpenPalette(PaletteMode::Spotlight));
        }

        #[unsafe(method(circleFind:))]
        fn find(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::OpenPalette(PaletteMode::Find));
        }

        #[unsafe(method(circleGiveTask:))]
        fn give_task(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::GiveTask);
        }

        #[unsafe(method(circleReload:))]
        fn reload(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Reload);
        }

        #[unsafe(method(circleBack:))]
        fn back(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Back);
        }

        #[unsafe(method(circleForward:))]
        fn forward(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Forward);
        }

        #[unsafe(method(circlePreviousTab:))]
        fn previous_tab(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::PrevTab);
        }

        #[unsafe(method(circleNextTab:))]
        fn next_tab(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::NextTab);
        }

        /// The item's tag says which tab.
        #[unsafe(method(circleGoToTab:))]
        fn go_to_tab(&self, sender: Option<&AnyObject>) {
            if let Some(item) = sender.and_then(|s| s.downcast_ref::<NSMenuItem>()) {
                menu_action(Action::TabIndex(item.tag() as usize));
            }
        }

        #[unsafe(method(circleZoomIn:))]
        fn zoom_in(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Zoom(1));
        }

        #[unsafe(method(circleZoomOut:))]
        fn zoom_out(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Zoom(-1));
        }

        #[unsafe(method(circleActualSize:))]
        fn actual_size(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Zoom(0));
        }

        #[unsafe(method(circleDevTools:))]
        fn dev_tools(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::DevTools);
        }

        #[unsafe(method(circleNetwork:))]
        fn network(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Network);
        }

        #[unsafe(method(circleDockRight:))]
        fn dock_right(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::DockDevTools(DevToolsDock::Right));
        }

        #[unsafe(method(circleDockBottom:))]
        fn dock_bottom(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::DockDevTools(DevToolsDock::Bottom));
        }

        #[unsafe(method(circleDockWindow:))]
        fn dock_window(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::DockDevTools(DevToolsDock::Window));
        }

        #[unsafe(method(circleAppearanceSystem:))]
        fn appearance_system(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Appearance(Appearance::System));
        }

        #[unsafe(method(circleAppearanceLight:))]
        fn appearance_light(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Appearance(Appearance::Light));
        }

        #[unsafe(method(circleAppearanceDark:))]
        fn appearance_dark(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Appearance(Appearance::Dark));
        }

        #[unsafe(method(circleShowSettings:))]
        fn show_settings(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowSettings);
        }

        #[unsafe(method(circleShowUpdates:))]
        fn show_updates(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowUpdates);
        }

        #[unsafe(method(circleShowStats:))]
        fn show_stats(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowStats);
        }

        #[unsafe(method(circleShowExtensions:))]
        fn show_extensions(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowExtensions);
        }

        #[unsafe(method(circleRecordVideo:))]
        fn record_video(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Record(Format::Video));
        }

        #[unsafe(method(circleRecordGif:))]
        fn record_gif(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::Record(Format::Gif));
        }

        #[unsafe(method(circleShowWhatsNew:))]
        fn show_whats_new(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowWhatsNew);
        }

        #[unsafe(method(circleReportBug:))]
        fn report_bug(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ReportBug);
        }

        #[unsafe(method(circleShowHistory:))]
        fn show_history(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ShowHistory);
        }

        #[unsafe(method(circleClearBrowsingData:))]
        fn clear_browsing_data(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ClearBrowsingData);
        }

        #[unsafe(method(circleViewSource:))]
        fn view_source(&self, _sender: Option<&AnyObject>) {
            menu_action(Action::ViewSource);
        }
    }

    unsafe impl NSApplicationDelegate for CircleAppDelegate {
        #[unsafe(method(applicationShouldTerminate:))]
        unsafe fn application_should_terminate(
            &self,
            _sender: &NSApplication,
        ) -> NSApplicationTerminateReply {
            NSApplicationTerminateReply::TerminateNow
        }

        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        unsafe fn application_should_handle_reopen(
            &self,
            _sender: &NSApplication,
            _visible: Bool,
        ) -> Bool {
            controller::dispatch(Cmd::OpenUrls(Vec::new()));
            Bool::NO
        }

        #[unsafe(method(application:openURLs:))]
        unsafe fn application_open_urls(
            &self,
            _application: &NSApplication,
            urls: &NSArray<NSURL>,
        ) {
            let urls = urls
                .iter()
                .filter_map(|url| url.absoluteString())
                .map(|s| s.to_string())
                .collect();
            controller::dispatch(Cmd::OpenUrls(urls));
        }

        #[unsafe(method(applicationSupportsSecureRestorableState:))]
        unsafe fn application_supports_secure_restorable_state(
            &self,
            _sender: &NSApplication,
        ) -> Bool {
            Bool::YES
        }
    }
);

impl CircleAppDelegate {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

/// Must run before anything touches `NSApp`, so that the shared application
/// is a [`CircleApplication`].
pub fn init_application() {
    let _ = CircleApplication::shared_application();
    let mtm = MainThreadMarker::new().expect("not on the main thread");
    assert!(NSApp(mtm).isKindOfClass(CircleApplication::class()));
}

pub fn install_app_delegate() -> Retained<CircleAppDelegate> {
    let mtm = MainThreadMarker::new().expect("not on the main thread");
    let delegate = CircleAppDelegate::new(mtm);
    let app = NSApp(mtm);
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    install_menu(mtm, &app);
    track_pointer_in_overlays();
    delegate
}

fn item(
    mtm: MainThreadMarker,
    title: &str,
    action: Option<Sel>,
    key: &str,
    modifiers: NSEventModifierFlags,
) -> Retained<NSMenuItem> {
    let item = unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            action,
            &NSString::from_str(key),
        )
    };
    if !key.is_empty() {
        item.setKeyEquivalentModifierMask(modifiers);
    }
    item
}

fn submenu(
    mtm: MainThreadMarker,
    title: &str,
    items: Vec<Retained<NSMenuItem>>,
) -> Retained<NSMenuItem> {
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
    for entry in &items {
        menu.addItem(entry);
    }
    let parent = item(mtm, title, None, "", NSEventModifierFlags::empty());
    parent.setSubmenu(Some(&menu));
    parent
}

fn install_menu(mtm: MainThreadMarker, app: &NSApplication) {
    let cmd = NSEventModifierFlags::Command;
    let cmd_alt = NSEventModifierFlags::Command | NSEventModifierFlags::Option;
    let cmd_shift = NSEventModifierFlags::Command | NSEventModifierFlags::Shift;
    let cmd_alt_shift = cmd_alt | NSEventModifierFlags::Shift;
    let none = NSEventModifierFlags::empty();
    let separator = || NSMenuItem::separatorItem(mtm);

    let app_menu = submenu(
        mtm,
        "Circle",
        vec![
            item(
                mtm,
                "About Circle",
                Some(sel!(orderFrontStandardAboutPanel:)),
                "",
                none,
            ),
            item(
                mtm,
                "Check for Updates…",
                Some(sel!(circleShowUpdates:)),
                "",
                none,
            ),
            separator(),
            item(mtm, "Settings…", Some(sel!(circleShowSettings:)), ",", cmd),
            item(
                mtm,
                "Extensions…",
                Some(sel!(circleShowExtensions:)),
                "",
                none,
            ),
            separator(),
            item(mtm, "Hide Circle", Some(sel!(hide:)), "h", cmd),
            item(
                mtm,
                "Hide Others",
                Some(sel!(hideOtherApplications:)),
                "h",
                cmd_alt,
            ),
            item(
                mtm,
                "Show All",
                Some(sel!(unhideAllApplications:)),
                "",
                none,
            ),
            separator(),
            item(mtm, "Quit Circle", Some(sel!(terminate:)), "q", cmd),
        ],
    );
    let edit_menu = submenu(
        mtm,
        "Edit",
        vec![
            item(mtm, "Undo", Some(sel!(undo:)), "z", cmd),
            item(mtm, "Redo", Some(sel!(redo:)), "z", cmd_shift),
            separator(),
            item(mtm, "Cut", Some(sel!(cut:)), "x", cmd),
            item(mtm, "Copy", Some(sel!(copy:)), "c", cmd),
            item(mtm, "Paste", Some(sel!(paste:)), "v", cmd),
            item(
                mtm,
                "Paste and Match Style",
                Some(sel!(pasteAndMatchStyle:)),
                "v",
                cmd_alt_shift,
            ),
            item(mtm, "Delete", Some(sel!(delete:)), "", none),
            item(mtm, "Select All", Some(sel!(selectAll:)), "a", cmd),
        ],
    );
    let developer_menu = submenu(
        mtm,
        "Developer",
        vec![
            item(
                mtm,
                "Developer Tools",
                Some(sel!(circleDevTools:)),
                "i",
                cmd_alt,
            ),
            item(mtm, "Network", Some(sel!(circleNetwork:)), "e", cmd_alt),
            item(
                mtm,
                "View Source",
                Some(sel!(circleViewSource:)),
                "u",
                cmd_alt,
            ),
            separator(),
            item(mtm, "Dock to Right", Some(sel!(circleDockRight:)), "", none),
            item(
                mtm,
                "Dock to Bottom",
                Some(sel!(circleDockBottom:)),
                "",
                none,
            ),
            item(
                mtm,
                "Open in Separate Window",
                Some(sel!(circleDockWindow:)),
                "",
                none,
            ),
        ],
    );
    let file_menu = submenu(
        mtm,
        "File",
        vec![
            item(mtm, "New Tab", Some(sel!(circleCommandBar:)), "t", cmd),
            item(
                mtm,
                "Open Location…",
                Some(sel!(circleOpenLocation:)),
                "l",
                cmd,
            ),
            item(
                mtm,
                "Fap Mode",
                Some(sel!(circlePrivateSpace:)),
                "n",
                cmd | NSEventModifierFlags::Shift,
            ),
            item(
                mtm,
                "End Fap Mode",
                Some(sel!(circleEndPrivate:)),
                ".",
                cmd | NSEventModifierFlags::Shift,
            ),
            separator(),
            item(mtm, "Close Tab", Some(sel!(circleCloseTab:)), "w", cmd),
            item(
                mtm,
                "Reopen Closed Tab",
                Some(sel!(circleReopenClosed:)),
                "t",
                cmd | NSEventModifierFlags::Shift,
            ),
        ],
    );
    let view_menu = submenu(
        mtm,
        "View",
        vec![
            item(mtm, "Command Bar", Some(sel!(circleSpotlight:)), "k", cmd),
            item(
                mtm,
                "Toggle Sidebar",
                Some(sel!(circleToggleSidebar:)),
                "s",
                cmd,
            ),
            item(
                mtm,
                "Give an Agent a Task…",
                Some(sel!(circleGiveTask:)),
                "j",
                cmd,
            ),
            item(mtm, "Find in Page", Some(sel!(circleFind:)), "f", cmd),
            separator(),
            submenu(
                mtm,
                "Appearance",
                vec![
                    item(
                        mtm,
                        "Match System",
                        Some(sel!(circleAppearanceSystem:)),
                        "",
                        none,
                    ),
                    item(mtm, "Light", Some(sel!(circleAppearanceLight:)), "", none),
                    item(mtm, "Dark", Some(sel!(circleAppearanceDark:)), "", none),
                ],
            ),
            separator(),
            item(
                mtm,
                "Record Video…",
                Some(sel!(circleRecordVideo:)),
                "r",
                cmd_alt,
            ),
            item(
                mtm,
                "Record GIF…",
                Some(sel!(circleRecordGif:)),
                "r",
                cmd_alt | NSEventModifierFlags::Shift,
            ),
            separator(),
            item(mtm, "History", Some(sel!(circleShowHistory:)), "y", cmd),
            item(mtm, "Focus", Some(sel!(circleShowStats:)), "", cmd),
            item(
                mtm,
                "Clear Browsing Data…",
                Some(sel!(circleClearBrowsingData:)),
                "\u{8}",
                cmd | NSEventModifierFlags::Shift,
            ),
            separator(),
            // Not "[" and "]": macOS would run these without Shift as well.
            item(mtm, "Back", Some(sel!(circleBack:)), "{", cmd_shift),
            item(mtm, "Forward", Some(sel!(circleForward:)), "}", cmd_shift),
            item(mtm, "Reload Page", Some(sel!(circleReload:)), "r", cmd),
            separator(),
            item(mtm, "Actual Size", Some(sel!(circleActualSize:)), "0", cmd),
            item(mtm, "Zoom In", Some(sel!(circleZoomIn:)), "=", cmd),
            item(mtm, "Zoom Out", Some(sel!(circleZoomOut:)), "-", cmd),
            separator(),
            developer_menu,
        ],
    );
    let help_menu = submenu(
        mtm,
        "Help",
        vec![
            item(
                mtm,
                "What's New in Circle",
                Some(sel!(circleShowWhatsNew:)),
                "",
                none,
            ),
            item(mtm, "Report a Bug…", Some(sel!(circleReportBug:)), "", none),
        ],
    );
    let go_to_tab = (1..=9)
        .map(|n: isize| {
            let title = match n {
                9 => "Last Tab".to_owned(),
                _ => format!("Tab {n}"),
            };
            let item = item(mtm, &title, Some(sel!(circleGoToTab:)), &n.to_string(), cmd);
            item.setTag(n - 1);
            item
        })
        .collect();
    let window_menu = submenu(
        mtm,
        "Window",
        vec![
            item(mtm, "Minimize", Some(sel!(performMiniaturize:)), "m", cmd),
            item(mtm, "Zoom", Some(sel!(performZoom:)), "", none),
            separator(),
            item(
                mtm,
                "Previous Tab",
                Some(sel!(circlePreviousTab:)),
                "[",
                cmd,
            ),
            item(mtm, "Next Tab", Some(sel!(circleNextTab:)), "]", cmd),
            submenu(mtm, "Go to Tab", go_to_tab),
            separator(),
            item(
                mtm,
                "Bring All to Front",
                Some(sel!(arrangeInFront:)),
                "",
                none,
            ),
        ],
    );

    let main_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(""));
    main_menu.addItem(&app_menu);
    main_menu.addItem(&file_menu);
    main_menu.addItem(&edit_menu);
    main_menu.addItem(&view_menu);
    main_menu.addItem(&window_menu);
    main_menu.addItem(&help_menu);
    app.setMainMenu(Some(&main_menu));
    app.setWindowsMenu(window_menu.submenu().as_deref());
}

#[cfg(test)]
mod tests {
    use super::*;
    use cef::{DraggableRegion, Rect};

    #[test]
    fn app_copies_live_beside_the_temp_dir() {
        let dir = app_copies_dir("dev.example.App").unwrap();
        assert!(dir.is_absolute());
        assert!(dir.ends_with("X/dev.example.App.code_sign_clone"));
        assert!(dir.parent().unwrap().with_file_name("T").is_dir());
        assert_eq!(app_copies_dir(""), None);
    }

    fn region(x: i32, y: i32, width: i32, height: i32, draggable: bool) -> DraggableRegion {
        DraggableRegion {
            bounds: Rect {
                x,
                y,
                width,
                height,
            },
            draggable: draggable as _,
        }
    }

    #[test]
    fn stripes_stay_put_when_the_page_moves() {
        // A page as the sidebar slides open, and one in a split.
        for (x, y, height) in [(0.0, 0.0, 700.0), (97.0, 0.0, 700.0), (244.0, 5.0, 431.0)] {
            let start = first_stripe(CGPoint::new(x, y), height);
            assert!(start <= -height && start > -height - 2.0 * STRIPE);
            // In the window, stripes start a whole number of periods from its corner.
            assert_eq!((start + x - y).rem_euclid(2.0 * STRIPE), 0.0);
        }
    }

    #[test]
    fn no_drag_regions_carve_out_buttons() {
        // A 252x46 title bar with a button at x=180..208.
        let regions = [region(0, 0, 252, 46, true), region(180, 9, 28, 28, false)];
        assert!(in_drag_region(&regions, 130.0, 22.0));
        assert!(!in_drag_region(&regions, 190.0, 22.0));
        assert!(!in_drag_region(&regions, 130.0, 60.0));
        assert!(!in_drag_region(&[], 10.0, 10.0));
    }
}

#[cfg(test)]
mod corner_tests {
    use super::*;

    #[test]
    fn stripes_carry_on_between_split_pages() {
        let ring =
            |x: f64, y: f64, w: f64, h: f64| CGRect::new(CGPoint::new(x, y), CGSize::new(w, h));
        // Side by side: their rings share the 8-point gap.
        let pair = [ring(0.0, 0.0, 508.0, 800.0), ring(500.0, 0.0, 508.0, 800.0)];
        assert_eq!(outer_radii(&pair, 0, 18.0), [0.0, 0.0, 18.0, 18.0]);
        assert_eq!(outer_radii(&pair, 1, 18.0), [18.0, 18.0, 0.0, 0.0]);
        // Alone, every corner is the window's.
        assert_eq!(outer_radii(&pair[..1], 0, 18.0), [18.0; 4]);
    }
}
