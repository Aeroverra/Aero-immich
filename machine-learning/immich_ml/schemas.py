from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from enum import Enum
from typing import Annotated, Any, Literal, Protocol, TypeAlias

import numpy as np
import numpy.typing as npt
from pydantic import ConfigDict, Field
from typing_extensions import NotRequired, TypedDict


class StrEnum(str, Enum):
    __str__ = str.__str__


class BoundingBox(TypedDict):
    x1: int
    y1: int
    x2: int
    y2: int


class ModelTask(StrEnum):
    FACIAL_RECOGNITION = "facial-recognition"
    FACE_ATTRIBUTES = "face-attributes"
    IMAGE_QUALITY = "image-quality"
    SEARCH = "clip"
    OCR = "ocr"
    SPEECH_TO_TEXT = "speech-to-text"
    PET_RECOGNITION = "pet-recognition"


class ModelType(StrEnum):
    DETECTION = "detection"
    LANDMARKS = "landmarks"
    QUALITY = "quality"
    RECOGNITION = "recognition"
    TEXTUAL = "textual"
    TRANSCRIPTION = "transcription"
    VISUAL = "visual"


class ModelFormat(StrEnum):
    ARMNN = "armnn"
    ONNX = "onnx"
    RKNN = "rknn"


class ModelSource(StrEnum):
    DINOV2 = "dinov2"
    INSIGHTFACE = "insightface"
    MCLIP = "mclip"
    MEDIAPIPE = "mediapipe"
    OPENCLIP = "openclip"
    OPENCV = "opencv"
    PADDLE = "paddle"
    RFDETR = "rfdetr"
    WHISPER = "whisper"


class ModelOrganization(StrEnum):
    APP = "immich-app"
    TESTING = "immich-testing"


ModelIdentity = tuple[ModelType, ModelTask]


class SessionNode(Protocol):
    @property
    def name(self) -> str: ...

    @property
    def shape(self) -> tuple[int | str, ...]: ...  # ORT names a symbolic dim rather than sizing it


ModelTensor: TypeAlias = npt.NDArray[np.float32] | npt.NDArray[np.int32] | npt.NDArray[np.uint8]
ModelInput = Mapping[str, ModelTensor]


@dataclass(frozen=True)
class Shape:
    batch: int
    height: int | None = None
    width: int | None = None

    @property
    def pins(self) -> dict[str, int]:
        return {name: size for name, size in asdict(self).items() if size is not None}


class ModelGraph(Protocol):
    def run(
        self,
        output_names: list[str] | None,
        input_feed: ModelInput,
        run_options: Any = None,
    ) -> list[npt.NDArray[np.float32]]: ...

    def get_inputs(self) -> Sequence[SessionNode]: ...

    def get_outputs(self) -> Sequence[SessionNode]: ...

    def get_metadata(self) -> dict[str, str]: ...

    @property
    def normalizes_input(self) -> bool: ...


class ModelSession(Protocol):
    @property
    def shapes(self) -> tuple[Shape, ...]: ...

    @property
    def batches(self) -> tuple[int, ...]: ...

    def for_shape(self, shape: Shape) -> ModelGraph: ...

    def warm(self) -> None: ...


class FaceCandidates(TypedDict):
    """Faces the detector saw but did not accept, each as it was last seen and how far the image was turned for it."""

    boxes: npt.NDArray[np.float32]
    scores: npt.NDArray[np.float32]
    landmarks: npt.NDArray[np.float32]
    angles: npt.NDArray[np.float32]


class FaceDetectionOutput(TypedDict):
    boxes: npt.NDArray[np.float32]
    scores: npt.NDArray[np.float32]
    landmarks: npt.NDArray[np.float32]
    candidates: NotRequired[FaceCandidates]


class DetectedFace(TypedDict):
    boundingBox: BoundingBox
    embedding: str
    score: float


class FaceCandidate(TypedDict):
    boundingBox: BoundingBox
    score: float
    landmarks: npt.NDArray[np.float32]
    angle: float


class FacesWithCandidates(TypedDict):
    faces: list[DetectedFace]
    candidates: list[FaceCandidate]


FacialRecognitionOutput = list[DetectedFace] | FacesWithCandidates


PetSpecies = Literal["cat", "dog"]


class DetectedPet(TypedDict):
    boundingBox: BoundingBox
    score: float
    species: PetSpecies


class RecognizedPet(DetectedPet):
    embedding: str


class FaceAttributesBox(TypedDict):
    """A face box in the coordinates of the image size it was stored with."""

    x1: float
    y1: float
    x2: float
    y2: float
    imageWidth: int
    imageHeight: int


class FaceAttributes(TypedDict):
    detected: bool
    eyeBlinkLeft: float | None
    eyeBlinkRight: float | None
    smile: float | None
    yaw: float | None
    pitch: float | None
    roll: float | None
    sharpness: float | None


FaceAttributesOutput = list[FaceAttributes]


class ImageQualityOutput(TypedDict):
    sharpness: float
    exposureClipped: float
    brightness: float


class TranscriptionSegment(TypedDict):
    start: float
    end: float
    text: str


class TranscriptionOutput(TypedDict):
    language: str
    languageProbability: float
    duration: float
    segments: list[TranscriptionSegment]


class Options:
    __pydantic_config__ = ConfigDict(extra="ignore")  # so that an older service ignores an option a newer server adds


@dataclass(frozen=True)
class VisualOptions(Options):
    pass


@dataclass(frozen=True)
class TextualOptions(Options):
    language: str | None = None


@dataclass(frozen=True)
class RotationRetryOptions(Options):
    min_score: Annotated[float, Field(alias="minScore")] = 0.6
    min_candidate_score: Annotated[float, Field(alias="minCandidateScore")] = 0.2


@dataclass(frozen=True)
class FaceDetectionOptions(Options):
    min_score: Annotated[float, Field(alias="minScore")] = 0.7
    rotation_retry: Annotated[RotationRetryOptions | None, Field(alias="rotationRetry")] = None


@dataclass(frozen=True)
class FaceRecognitionOptions(Options):
    pass


@dataclass(frozen=True)
class TextDetectionOptions(Options):
    max_resolution: Annotated[int, Field(alias="maxResolution")] = 736
    min_score: Annotated[float, Field(alias="minScore")] = 0.5


@dataclass(frozen=True)
class TextRecognitionOptions(Options):
    min_score: Annotated[float, Field(alias="minScore")] = 0.9


@dataclass(frozen=True)
class FaceAttributesOptions(Options):
    # the faces to describe, in the order their attributes are returned; they are never detected again
    faces: tuple[FaceAttributesBox, ...] = ()


@dataclass(frozen=True)
class ImageQualityOptions(Options):
    pass


TranscriptionComputeType = Literal["auto", "int8", "int8_float16", "int8_float32", "float16", "float32"]


@dataclass(frozen=True)
class TranscriptionOptions(Options):
    language: str | None = None  # detected for every input when left out
    # how the model computes; auto is int8_float16 on a GPU and int8 on a CPU
    compute_type: Annotated[TranscriptionComputeType, Field(alias="computeType")] = "auto"
    vad_filter: Annotated[bool, Field(alias="vadFilter")] = True
    beam_size: Annotated[int, Field(alias="beamSize", ge=1)] = 5


@dataclass(frozen=True)
class PetDetectionOptions(Options):
    min_score: Annotated[float, Field(alias="minScore")] = 0.5


@dataclass(frozen=True)
class PetRecognitionOptions(Options):
    pass


InferenceResponse = dict[str, Any]
