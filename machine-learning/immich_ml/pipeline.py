from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Annotated, Any

from pydantic import ConfigDict, Field, with_config

from .models.base import InferenceEntry, InferenceModel
from .models.clip.textual import BaseCLIPTextualEncoder, MClipTextualEncoder, OpenClipTextualEncoder
from .models.clip.visual import OpenClipVisualEncoder
from .models.constants import get_model_source
from .models.face_attributes.landmarks import FaceLandmarker
from .models.facial_recognition.detection import FaceDetector
from .models.facial_recognition.recognition import FaceRecognizer
from .models.image_quality.laplacian import LaplacianImageQuality
from .models.ocr.detection import TextDetector
from .models.ocr.recognition import TextRecognizer
from .models.pet_recognition.detection import PetDetector
from .models.pet_recognition.recognition import PetRecognizer
from .models.speech_to_text.whisper import WhisperTranscriber
from .schemas import (
    FaceAttributesOptions,
    FaceDetectionOptions,
    FaceRecognitionOptions,
    ImageQualityOptions,
    ModelSource,
    Options,
    PetDetectionOptions,
    PetRecognitionOptions,
    TextDetectionOptions,
    TextRecognitionOptions,
    TextualOptions,
    TranscriptionOptions,
    VisualOptions,
)

STRICT = ConfigDict(extra="forbid")


def textual(model_name: str) -> type[BaseCLIPTextualEncoder]:
    return MClipTextualEncoder if get_model_source(model_name) == ModelSource.MCLIP else OpenClipTextualEncoder


@with_config(STRICT)
@dataclass(frozen=True)
class Slot[O: Options]:
    model_name: Annotated[str, Field(alias="modelName")]
    options: Annotated[O, Field(default_factory=dict, validate_default=True)]  # left out, it takes their defaults

    def entry(self, model: type[InferenceModel[O]]) -> InferenceEntry[O]:
        return InferenceEntry(model, self.model_name, self.options)


@with_config(STRICT)
@dataclass(frozen=True)
class Clip:
    visual: Slot[VisualOptions] | None = None
    textual: Slot[TextualOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class FacialRecognition:
    detection: Slot[FaceDetectionOptions] | None = None
    recognition: Slot[FaceRecognitionOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class Ocr:
    detection: Slot[TextDetectionOptions] | None = None
    recognition: Slot[TextRecognitionOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class FaceAttributes:
    landmarks: Slot[FaceAttributesOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class ImageQuality:
    quality: Slot[ImageQualityOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class SpeechToText:
    transcription: Slot[TranscriptionOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class PetRecognition:
    detection: Slot[PetDetectionOptions] | None = None
    recognition: Slot[PetRecognitionOptions] | None = None


@with_config(STRICT)
@dataclass(frozen=True)
class PipelineRequest:
    clip: Clip = field(default_factory=Clip)
    facial_recognition: Annotated[FacialRecognition, Field(alias="facial-recognition")] = field(
        default_factory=FacialRecognition
    )
    ocr: Ocr = field(default_factory=Ocr)
    face_attributes: Annotated[FaceAttributes, Field(alias="face-attributes")] = field(default_factory=FaceAttributes)
    image_quality: Annotated[ImageQuality, Field(alias="image-quality")] = field(default_factory=ImageQuality)
    speech_to_text: Annotated[SpeechToText, Field(alias="speech-to-text")] = field(default_factory=SpeechToText)
    pet_recognition: Annotated[PetRecognition, Field(alias="pet-recognition")] = field(default_factory=PetRecognition)

    def entries(self) -> Iterator[InferenceEntry[Any]]:
        if (visual := self.clip.visual) is not None:
            yield visual.entry(OpenClipVisualEncoder)
        if (text := self.clip.textual) is not None:
            yield text.entry(textual(text.model_name))
        if (detection := self.facial_recognition.detection) is not None:
            yield detection.entry(FaceDetector)
        if (recognition := self.facial_recognition.recognition) is not None:
            yield recognition.entry(FaceRecognizer)
        if (boxes := self.ocr.detection) is not None:
            yield boxes.entry(TextDetector)
        if (reading := self.ocr.recognition) is not None:
            yield reading.entry(TextRecognizer)
        if (landmarks := self.face_attributes.landmarks) is not None:
            yield landmarks.entry(FaceLandmarker)
        if (quality := self.image_quality.quality) is not None:
            yield quality.entry(LaplacianImageQuality)
        if (transcription := self.speech_to_text.transcription) is not None:
            yield transcription.entry(WhisperTranscriber)
        if (pets := self.pet_recognition.detection) is not None:
            yield pets.entry(PetDetector)
        if (identities := self.pet_recognition.recognition) is not None:
            yield identities.entry(PetRecognizer)
