# Voice-ID test fixtures

- `*.i16`: 3-second clips, raw 16 kHz 16-bit mono PCM, from LibriSpeech
  (dev-clean), speakers 2035, 2086 and 1988. LibriSpeech is by Vassil
  Panayotov, Guoguo Chen, Daniel Povey and Sanjeev Khudanpur, from LibriVox
  audiobooks, licensed CC BY 4.0: https://www.openslr.org/12
- `ref_fbank_2035_0.f32`: fbank features of `2035_0` computed in Python with
  kaldi-native-fbank (same options as app/js/voices/fbank.js), little-endian
  float32, 298 frames x 80.
- `ref_embedding_2035_0.json`: the model's normalized voiceprint for
  `2035_0`, computed in Python with onnxruntime.
