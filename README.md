# Live English captions from a Chrome tab

With Node 22+ and an OpenAI API key available as `OPENAI_API_KEY`, run `node server.mjs` and open http://127.0.0.1:8765 in Chrome or Chromium.

Open the linked Arabic sample in a second tab, choose it as the source with tab audio enabled, and start playback when connected. Compare the English captions with the sample's reference. Stop the session before starting another trial. Any Chrome tab with supported spoken audio can serve as the source.

The loopback server exchanges the API key for a short-lived translation credential. The browser streams the selected tab's audio to OpenAI over WebRTC. The target language is English and the source language is automatic. Only the translated text is displayed.

The first-caption timer measures from the first locally detected sound after connection to the first English text event. Use a paused, speech-only clip for repeatable measurements. The included Arabic sample is synthesized speech.
