#!/usr/bin/env python3
"""Lets Chromium play H.264 and AAC with macOS's own decoders, with none of
its own built in. Usage: patch.py <chromium/src>. Safe to run twice."""
import sys, pathlib
root = pathlib.Path(sys.argv[1])
MARK = "Circle:"

def edit(path, changes):
    file = root / path
    text = file.read_text()
    if MARK in text:
        print("already patched", path); return
    for old, new in changes:
        assert text.count(old) == 1, f"{path}: found {text.count(old)} times: {old[:70]!r}"
        text = text.replace(old, new)
    file.write_text(text)
    print("patched", path)

# FFmpeg stays without the H.264 and AAC decoders; the platform has them.
edit("media/BUILD.gn", [(
'if (proprietary_codecs && media_use_ffmpeg) {\n  assert(',
'# Circle: on macOS the platform decodes H.264 and AAC, so FFmpeg needn\'t.\n'
'if (proprietary_codecs && media_use_ffmpeg && !is_mac) {\n  assert(')])

edit("media/mojo/services/gpu_mojo_media_client_mac.cc", [(
'    audio_configs.emplace_back(AudioCodec::kAAC, AudioCodecProfile::kXHE_AAC);\n',
'    audio_configs.emplace_back(AudioCodec::kAAC, AudioCodecProfile::kXHE_AAC);\n'
'    // Circle: every other kind of AAC too.\n'
'    audio_configs.emplace_back(AudioCodec::kAAC, AudioCodecProfile::kUnknown);\n')])

edit("media/filters/mac/audio_toolbox_audio_decoder.cc", [
('''  // We use AudioToolbox for decoding xHE-AAC content and that's available on
  // macOS 10.15 or higher.
  return config.profile() == AudioCodecProfile::kXHE_AAC;
}

struct InputData {
  raw_ptr<DecoderBuffer> buffer = nullptr;
''',
'''  // Circle: AudioToolbox decodes all AAC, as FFmpeg is built without it.
  // Without extra data there is nothing to describe the stream with.
  return config.codec() == AudioCodec::kAAC && !config.extra_data().empty();
}

// The size of the ADTS header the demuxers put before each AAC packet, or 0.
// AudioToolbox wants packets without it.
size_t AdtsHeaderSize(base::span<const uint8_t> data) {
  constexpr size_t kHeaderSize = 7;
  constexpr size_t kHeaderSizeWithCrc = 9;
  if (data.size() < kHeaderSize || data[0] != 0xff ||
      (data[1] & 0xf6) != 0xf0) {
    return 0;
  }
  const size_t frame_size = ((data[3] & 0x03u) << 11) |
                            (static_cast<size_t>(data[4]) << 3) |
                            (data[5] >> 5);
  if (frame_size != data.size()) {
    return 0;
  }
  const size_t header_size =
      (data[1] & 0x01) ? kHeaderSize : kHeaderSizeWithCrc;
  return header_size < data.size() ? header_size : 0;
}

// Describes the best format in an AAC stream. HE-AAC lists several: the
// first has the full sample rate and channels, the last only its AAC-LC core.
OSStatus GetAacFormat(const std::vector<uint8_t>& magic_cookie,
                      AudioStreamBasicDescription* format) {
  AudioFormatInfo info = {};
  info.mASBD.mFormatID = kAudioFormatMPEG4AAC;
  info.mMagicCookie = magic_cookie.data();
  info.mMagicCookieSize = magic_cookie.size();
  UInt32 size = 0;
  OSStatus status = AudioFormatGetPropertyInfo(kAudioFormatProperty_FormatList,
                                               sizeof(info), &info, &size);
  if (status != noErr) {
    return status;
  }
  std::vector<AudioFormatListItem> formats(size / sizeof(AudioFormatListItem));
  if (formats.empty()) {
    return kAudioFormatUnsupportedDataFormatError;
  }
  size = formats.size() * sizeof(AudioFormatListItem);
  status = AudioFormatGetProperty(kAudioFormatProperty_FormatList, sizeof(info),
                                  &info, &size, formats.data());
  if (status != noErr) {
    return status;
  }
  *format = formats[0].mASBD;
  return format->mSampleRate > 0 && format->mChannelsPerFrame > 0 &&
                 format->mFramesPerPacket > 0
             ? noErr
             : static_cast<OSStatus>(kAudioFormatUnsupportedDataFormatError);
}

struct InputData {
  raw_ptr<DecoderBuffer> buffer = nullptr;
  // Bytes of `buffer` to leave out at its start.
  size_t header_size = 0;
'''),
('''  buffer_list->mBuffers[0].mDataByteSize = input_data->buffer->size();
''','''  buffer_list->mBuffers[0].mDataByteSize = input_data->packet.mDataByteSize;
'''),
('''      const_cast<uint8_t*>(base::span(*input_data->buffer).data());
''','''      const_cast<uint8_t*>(base::span(*input_data->buffer)
                               .subspan(input_data->header_size)
                               .data());
'''),
('''        << "Only xHE-AAC/AC3/E-AC3 decoding is supported by this decoder.";
''','''        << "Only AAC/AC3/E-AC3 decoding is supported by this decoder.";
'''),
('''    input_data.packet.mDataByteSize = buffer->size();
''','''    if (strip_adts_) {
      input_data.header_size = AdtsHeaderSize(base::span(*buffer));
    }
    input_data.packet.mDataByteSize = buffer->size() - input_data.header_size;
'''),
('''  std::vector<uint8_t> magic_cookie;

  switch (config.codec()) {
    case AudioCodec::kAAC: {
      // Input is xHE-AAC / USAC.
      CHECK_EQ(config.profile(), AudioCodecProfile::kXHE_AAC);
''','''  std::vector<uint8_t> magic_cookie;
  const bool is_xhe_aac = config.profile() == AudioCodecProfile::kXHE_AAC;
  strip_adts_ = config.codec() == AudioCodec::kAAC && !is_xhe_aac;

  switch (config.codec()) {
    case AudioCodec::kAAC: {
      if (!is_xhe_aac) {
        magic_cookie = mp4::ESDescriptor::CreateEsds(config.extra_data());
        const auto status = GetAacFormat(magic_cookie, &input_format);
        if (status != noErr) {
          OSSTATUS_MEDIA_LOG(ERROR, status, media_log_)
              << "Couldn't read the AAC format";
          return false;
        }
        break;
      }

      // Input is xHE-AAC / USAC.
'''),
('''          << "AudioConverterSetProperty() failed";
      return false;
    }

    // macOS doesn't provide a default target loudness.''','''          << "AudioConverterSetProperty() failed";
      return false;
    }
  }

  if (is_xhe_aac) {
    // macOS doesn't provide a default target loudness.'''),
])
edit("media/filters/mac/audio_toolbox_audio_decoder.h", [(
'  base::TimeDelta last_input_timestamp_',
'  // Circle: whether packets may start with an ADTS header to leave out.\n'
'  bool strip_adts_ = false;\n\n'
'  base::TimeDelta last_input_timestamp_')])

# With no AAC decoder, FFmpeg can't tell the sample format of an MP4's AAC.
edit("media/ffmpeg/ffmpeg_common.cc", [(
"""      channel_layout = CHANNEL_LAYOUT_BITSTREAM;
      sample_format = kSampleFormatMpegHAudio;
      break;
#endif

""",
"""      channel_layout = CHANNEL_LAYOUT_BITSTREAM;
      sample_format = kSampleFormatMpegHAudio;
      break;
#endif

    // Circle: FFmpeg only demuxes AAC; AudioToolbox decodes it to this.
    case AudioCodec::kAAC:
      if (sample_format == kUnknownSampleFormat) {
        sample_format = kSampleFormatPlanarF32;
      }
      break;

""")])
