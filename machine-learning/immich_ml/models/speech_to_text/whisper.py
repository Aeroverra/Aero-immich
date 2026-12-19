from __future__ import annotations

from collections.abc import Hashable
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any, Self

import numpy as np
import onnxruntime as ort
from huggingface_hub import snapshot_download
from numpy.typing import NDArray

from immich_ml.config import log, settings
from immich_ml.models.base import InferenceModel
from immich_ml.models.constants import WHISPER_REPOS
from immich_ml.schemas import (
    ModelSource,
    ModelTask,
    ModelType,
    TranscriptionComputeType,
    TranscriptionOptions,
    TranscriptionOutput,
    TranscriptionSegment,
)

if TYPE_CHECKING:
    from faster_whisper import WhisperModel

# files of a CTranslate2 Whisper conversion, the same ones faster-whisper downloads itself
MODEL_FILES = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"]


@cache
def _device() -> str:
    import ctranslate2

    if "CUDAExecutionProvider" in ort.get_available_providers() and ctranslate2.get_cuda_device_count() > 0:
        return "cuda"
    return "cpu"


def _resolve_compute_type(compute_type: TranscriptionComputeType) -> str:
    if compute_type == "auto":
        return "int8_float16" if _device() == "cuda" else "int8"
    return compute_type


class WhisperTranscriber(InferenceModel[TranscriptionOptions]):
    """
    Transcribes 16 kHz mono audio with a CTranslate2 conversion of Whisper through faster-whisper.
    The model runs on CUDA when the CUDA build of ONNX Runtime is installed and a GPU is visible, otherwise on CPU.
    """

    depends = []
    identity = (ModelType.TRANSCRIPTION, ModelTask.SPEECH_TO_TEXT)
    sources = (ModelSource.WHISPER,)

    def __init__(self, model_name: str, compute_type: TranscriptionComputeType = "auto", **model_kwargs: Any) -> None:
        super().__init__(model_name, **model_kwargs)
        self.device = _device()
        self.compute_type = _resolve_compute_type(compute_type)

    @classmethod
    def graph(cls, options: TranscriptionOptions) -> Hashable:
        # the precision the model is loaded with, so requests that ask for another one get their own instance
        return _resolve_compute_type(options.compute_type)

    @classmethod
    def create(cls, model_name: str, options: TranscriptionOptions) -> Self:
        return cls(model_name, compute_type=options.compute_type)

    def download(self) -> None:
        # CTranslate2 conversions published for faster-whisper, not the Immich model repositories
        if self.cached:
            return
        log.info(f"Downloading transcription model '{self.model_name}' to {self.model_dir}. This may take a while.")
        snapshot_download(
            WHISPER_REPOS[self.model_name],
            cache_dir=self.cache_dir,
            local_dir=self.model_dir,
            allow_patterns=MODEL_FILES,
        )

    def _load(self) -> WhisperModel:
        from faster_whisper import WhisperModel

        log.info(f"Using {self.device} with compute type {self.compute_type} for model '{self.model_name}'")
        return WhisperModel(
            self.model_dir.as_posix(),
            device=self.device,
            device_index=int(settings.device_id) if self.device == "cuda" else 0,
            compute_type=self.compute_type,
            # its own cap, so one long transcription on a CPU leaves the other cores to the other models
            cpu_threads=settings.transcription_threads,
        )

    def build(self) -> None:
        self.load()  # CTranslate2 has no graphs to warm

    def _predict(self, inputs: NDArray[np.float32], options: TranscriptionOptions) -> TranscriptionOutput:
        segments, info = self.session.transcribe(  # type: ignore[attr-defined]
            inputs, language=options.language or None, vad_filter=options.vad_filter, beam_size=options.beam_size
        )
        # segments are decoded lazily while iterating
        transcribed: list[TranscriptionSegment] = [
            {"start": round(segment.start, 2), "end": round(segment.end, 2), "text": text}
            for segment in segments
            if (text := segment.text.strip())
        ]
        return {
            "language": info.language,
            "languageProbability": info.language_probability,
            "duration": round(info.duration, 2),
            "segments": transcribed,
        }

    @property
    def model_path(self) -> Path:
        return self.model_dir / "model.bin"
