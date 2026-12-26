from typing import Any

import numpy as np
from numpy.typing import NDArray
from PIL import Image

from immich_ml.config import settings
from immich_ml.models.transforms import decode_pil, normalize, serialize_np_array, widen
from immich_ml.schemas import (
    DetectedPet,
    ModelSource,
    ModelTask,
    ModelType,
    PetRecognitionOptions,
    RecognizedPet,
    Shape,
)
from immich_ml.sessions.policy import ShapePolicy, batches, runs

from ._pinned import MEAN, STD, PinnedModel

CROP_SIZE = 224


class PetRecognizer(PinnedModel[PetRecognitionOptions]):
    depends = [(ModelType.DETECTION, ModelTask.PET_RECOGNITION)]
    identity = (ModelType.RECOGNITION, ModelTask.PET_RECOGNITION)
    sources = (ModelSource.DINOV2,)

    def __init__(self, model_name: str, **model_kwargs: Any) -> None:
        super().__init__(model_name, **model_kwargs)
        sizes = batches(settings.max_batch_size.pet_recognition)
        self.shape_policy = ShapePolicy(dims=tuple(Shape(batch) for batch in sizes))

    def _predict(
        self,
        inputs: NDArray[np.uint8] | bytes | Image.Image,
        pets: list[DetectedPet],
        options: PetRecognitionOptions,
    ) -> list[RecognizedPet]:
        if not pets:
            return []
        image = decode_pil(inputs)
        recognized: list[RecognizedPet] = []
        for size in runs(len(pets), self.session.batches):
            batch = pets[len(recognized) : len(recognized) + size]
            embeddings = self._embed(np.stack([self._crop(image, pet) for pet in batch]))
            recognized += [
                {**pet, "embedding": serialize_np_array(embedding)}
                for pet, embedding in zip(batch, embeddings, strict=True)
            ]
        return recognized

    def _crop(self, image: Image.Image, pet: DetectedPet) -> NDArray[np.float32]:
        box = pet["boundingBox"]
        crop = image.crop((box["x1"], box["y1"], box["x2"], box["y2"]))
        # as in training: the whole box, squeezed into a square by the filter of Pillow that averages what it shrinks
        return np.array(crop.resize((CROP_SIZE, CROP_SIZE), Image.Resampling.BILINEAR), dtype=np.float32)

    def _embed(self, crops: NDArray[np.float32]) -> NDArray[np.float32]:
        session = self.session.for_shape(Shape(len(crops)))
        blob = normalize(crops, MEAN, STD).transpose(0, 3, 1, 2)
        embeddings: NDArray[np.float32] = widen(session.run(None, {session.get_inputs()[0].name: blob})[0])
        return embeddings
