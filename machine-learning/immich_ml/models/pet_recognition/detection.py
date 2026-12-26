import numpy as np
from numpy.typing import NDArray
from PIL import Image

from immich_ml.models.facial_recognition._ops import nms
from immich_ml.models.transforms import decode_pil, normalize, widen
from immich_ml.schemas import (
    DetectedPet,
    ModelSource,
    ModelTask,
    ModelType,
    PetDetectionOptions,
    PetSpecies,
)

from ._pinned import MEAN, STD, PinnedModel

SPECIES: dict[int, PetSpecies] = {17: "cat", 18: "dog"}
# bird, cat, dog, horse, sheep and cow, by COCO id. A query takes the best of these: without the others to win it, a
# horse would be a dog. Bear is left out, as it wins some large dogs.
ANIMALS = np.array([16, 17, 18, 19, 20, 21])
DUPLICATE_IOU = 0.7  # two queries can find one animal, mostly at a low score; two animals seldom overlap this much
MIN_SIDE = 2  # in pixels, below which there is nothing to recognize


class PetDetector(PinnedModel[PetDetectionOptions]):
    depends = []
    identity = (ModelType.DETECTION, ModelTask.PET_RECOGNITION)
    sources = (ModelSource.RFDETR,)
    narrows = False  # CUDA has no half precision GridSample, and leaving it to the CPU takes six times as long

    def _predict(
        self, inputs: NDArray[np.uint8] | bytes | Image.Image, options: PetDetectionOptions
    ) -> list[DetectedPet]:
        image = decode_pil(inputs)
        session = self.session.for_shape(self.shape_policy.dims[0])
        model_input = session.get_inputs()[0]
        size = int(model_input.shape[-1])
        resized = np.array(image.resize((size, size), Image.Resampling.BILINEAR), dtype=np.float32)
        blob = normalize(resized, MEAN, STD).transpose(2, 0, 1)[None]

        boxes, logits = (widen(output)[0] for output in session.run(["dets", "labels"], {model_input.name: blob}))
        return self.postprocess(boxes, logits, image.size, options.min_score)

    def postprocess(
        self, boxes: NDArray[np.float32], logits: NDArray[np.float32], size: tuple[int, int], min_score: float
    ) -> list[DetectedPet]:
        logits = logits[:, ANIMALS]
        classes = ANIMALS[logits.argmax(axis=1)]
        scores = (1 / (1 + np.exp(-logits.max(axis=1)))).astype(np.float32)
        centers, sides = boxes[:, :2], boxes[:, 2:]
        corners = np.concatenate([centers - sides / 2, centers + sides / 2], axis=1).clip(0, 1)
        corners = corners * np.array([*size, *size], dtype=np.float32)

        found = np.flatnonzero((scores >= min_score) & np.isin(classes, list(SPECIES)))
        found = found[nms(corners[found], scores[found], DUPLICATE_IOU)]

        pets: list[DetectedPet] = []
        for index in found:
            x1, y1, x2, y2 = corners[index].round().astype(int).tolist()
            if min(x2 - x1, y2 - y1) < MIN_SIDE:
                continue
            pets.append(
                {
                    "boundingBox": {"x1": x1, "y1": y1, "x2": x2, "y2": y2},
                    "score": float(scores[index]),
                    "species": SPECIES[int(classes[index])],
                }
            )
        return pets
