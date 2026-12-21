import numpy as np
from immich_model.constants import FACE_DETECTION_SIZE as DET_SIZE
from numpy.typing import NDArray

from immich_ml.models.base import InferenceModel
from immich_ml.models.transforms import decode_pil, letterbox, normalize, widen
from immich_ml.schemas import FaceDetectionOptions, FaceDetectionOutput, ModelSource, ModelTask, ModelType, Shape
from immich_ml.sessions.policy import ShapePolicy

from ._ops import decode_scrfd, nms
from ._rotation import DUPLICATE_IOU, Candidate, Found, overlap, retry_turned, roll


class FaceDetector(InferenceModel[FaceDetectionOptions]):
    depends = []
    identity = (ModelType.DETECTION, ModelTask.FACIAL_RECOGNITION)
    sources = (ModelSource.INSIGHTFACE,)
    shape_policy = ShapePolicy(dims=(Shape(batch=1, height=DET_SIZE, width=DET_SIZE),))

    def _predict(self, inputs: NDArray[np.uint8] | bytes, options: FaceDetectionOptions) -> FaceDetectionOutput:
        image = decode_pil(inputs)
        canvas, scale = letterbox(image, DET_SIZE)
        retry = options.rotation_retry
        if retry is None:
            scores, boxes, landmarks = self._detect(canvas, scale, options.min_score)
            return {"boxes": boxes.round(), "scores": scores, "landmarks": landmarks}

        min_turned_score = min(retry.min_score, options.min_score)
        min_candidate_score = min(retry.min_candidate_score, min_turned_score)
        scores, boxes, landmarks = self._detect(canvas, scale, min_candidate_score)
        accepted = scores >= options.min_score
        candidates = [
            Candidate(box, points, float(score), roll(points))
            for score, box, points in zip(scores[~accepted], boxes[~accepted], landmarks[~accepted])
        ]
        kept = list(boxes[accepted])
        retry_turned(
            np.asarray(image, dtype=np.uint8),
            DET_SIZE,
            candidates,
            kept,
            lambda turned: self._detect(turned, 1.0, min_candidate_score),
            min_turned_score,
            options.min_score,
        )
        turned = [candidate for candidate in candidates if candidate.accepted]
        rejected = [
            candidate
            for candidate in candidates
            if not candidate.accepted and all(overlap(candidate.box, box) <= DUPLICATE_IOU for box in kept)
        ]

        return {
            "boxes": np.concatenate([boxes[accepted], stack([face.box for face in turned], (0, 4))]).round(),
            "scores": np.concatenate([scores[accepted], np.array([face.score for face in turned], dtype=np.float32)]),
            "landmarks": np.concatenate([landmarks[accepted], stack([face.landmarks for face in turned], (0, 5, 2))]),
            "candidates": {
                "boxes": stack([face.box for face in rejected], (0, 4)).round(),
                "scores": np.array([face.score for face in rejected], dtype=np.float32),
                "landmarks": stack([face.landmarks for face in rejected], (0, 5, 2)),
                "angles": np.array([face.angle for face in rejected], dtype=np.float32),
            },
        }

    def _detect(self, canvas: NDArray[np.uint8], scale: float, min_score: float) -> Found:
        session = self.session.for_shape(self.shape_policy.dims[0])
        blob: NDArray[np.float32] | NDArray[np.uint8] = (
            canvas[None]
            if session.normalizes_input
            else normalize(canvas.astype(np.float32), 127.5, 128).transpose(2, 0, 1)[None]
        )

        heads = [widen(head) for head in session.run(None, {session.get_inputs()[0].name: blob})]
        scores, boxes, kps = decode_scrfd(heads, DET_SIZE)

        candidates = scores >= min_score
        scores, boxes, kps = scores[candidates], boxes[candidates] / scale, kps[candidates] / scale
        keep = nms(boxes, scores)

        return scores[keep], boxes[keep], kps[keep].reshape(-1, 5, 2)


def stack(arrays: list[NDArray[np.float32]], empty: tuple[int, ...]) -> NDArray[np.float32]:
    return np.stack(arrays).astype(np.float32) if arrays else np.empty(empty, dtype=np.float32)
