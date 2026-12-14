# Voice-ID model

`eres2net-en-voxceleb-16k.onnx` turns a few seconds of speech into a 192-number
voiceprint, so Fletcher can tell who's talking. It runs on the phone; no audio
leaves the device for this.

- Model: ERes2Net, English, trained on VoxCeleb, from the 3D-Speaker project
  by Alibaba's Tongyi Lab (`iic/speech_eres2net_sv_en_voxceleb_16k` on
  ModelScope), Apache License 2.0: https://github.com/modelscope/3D-Speaker
- ONNX export from sherpa-onnx's speaker-embedding models
  (huggingface.co/csukuangfj/speaker-embedding-models,
  `3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx`).
- Input: `x` [1, frames, 80] log-mel fbank (see app/js/voices/fbank.js),
  mean-normalized; output: `embedding` [1, 192].
- sha256: c4947caf150b8502fdd75bbe4089b971ab1ec42e90ee3ba547faca2cde44d9ee
