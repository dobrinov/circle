# Circle's engine for Apple Silicon

The ready-made CEF has no H.264 or AAC, so videos on Facebook and other sites
that offer nothing else don't play. On Apple Silicon Circle uses its own build
of the same CEF version, which passes both to macOS's decoders (VideoToolbox
and AudioToolbox), as Firefox does. It contains no H.264 or AAC decoder or
encoder; `package.sh` checks that. Every other platform uses the ready-made CEF.

- `version.sh`: the CEF version, and where the finished engine is downloaded
- `patch.py`: the changes to Chromium
- `build.sh`, `package.sh`: make the engine
- `fetch.sh`: downloads it and checks it against `sha256.txt`

To build Circle with it:

```sh
engine/fetch.sh ~/.local/share/circle-engine
CEF_PATH=~/.local/share/circle-engine cargo xtask run
```

## When CEF is updated

Chromium's security fixes only reach Apple Silicon users through a new engine,
so do this with every CEF update. CI fails until the versions match.

1. Update `version.sh`, with `REVISION=1`. The commit is the `g…` part of the
   CEF build's name. If only the patch changes, raise `REVISION` instead.
2. `engine/build.sh <work-dir>`: about 47 GB and 2 hours the first time. If
   `patch.py` stops at an assertion, Chromium changed there: adapt the patch.
3. `engine/package.sh <work-dir>`, then test it: `engine/fetch.sh <new-dir>
   <archive>`, and play an H.264 video in a build made with it.
4. Upload it. It must be a pre-release: installed copies look for updates in
   the latest full release.

   ```sh
   . engine/version.sh
   gh release create "$ENGINE_TAG" "<work-dir>/$ENGINE_FILE" --prerelease \
     --title "Engine $CEF_VERSION-$REVISION" --notes "CEF for Circle on Apple Silicon. Not an app."
   ```
5. Commit `version.sh` and `sha256.txt`.
