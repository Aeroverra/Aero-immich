"""
Second detection passes for faces that are not upright.

The detector scores a face lower the further it is turned, so a face lying sideways or upside down often stays under
the minimum score while its landmarks still tell which way it is turned. The image is turned by that angle and detected
again, and what is found is mapped back to the coordinates of the image as it was given.
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass

import cv2
import numpy as np
from numpy.typing import NDArray

UPRIGHT_TOLERANCE = 15.0
GROUP_TOLERANCE = 10.0
MAX_TURNS = 3
MAX_PASSES = 6
DUPLICATE_IOU = 0.4

Found = tuple[NDArray[np.float32], NDArray[np.float32], NDArray[np.float32]]
Detect = Callable[[NDArray[np.uint8]], Found]


@dataclass(eq=False)
class Candidate:
    box: NDArray[np.float32]
    landmarks: NDArray[np.float32]
    score: float
    roll: float
    angle: float = 0.0
    open: bool = True
    accepted: bool = False

    @property
    def upright(self) -> bool:
        return abs(self.roll) < UPRIGHT_TOLERANCE

    @property
    def target(self) -> float:
        return self.angle - self.roll

    def see(self, other: "Candidate") -> None:
        self.box, self.landmarks, self.score = other.box, other.landmarks, other.score
        self.roll, self.angle = other.roll, other.angle


def roll(landmarks: NDArray[np.float32]) -> float:
    """Degrees the line from the eyes to the mouth is off from pointing straight down."""
    eyes, mouth = landmarks[:2].mean(0), landmarks[3:].mean(0)
    return float(np.degrees(np.arctan2(mouth[0] - eyes[0], mouth[1] - eyes[1])))


def apart(first: float, second: float) -> float:
    return float(abs((first - second + 180.0) % 360.0 - 180.0))


def middle(box: NDArray[np.float32]) -> NDArray[np.float32]:
    return ((box[:2] + box[2:]) / 2).astype(np.float32)


def overlap(first: NDArray[np.float32], second: NDArray[np.float32]) -> float:
    width = min(first[2], second[2]) - max(first[0], second[0])
    height = min(first[3], second[3]) - max(first[1], second[1])
    if width <= 0 or height <= 0:
        return 0.0
    shared = width * height
    total = (first[2] - first[0]) * (first[3] - first[1]) + (second[2] - second[0]) * (second[3] - second[1]) - shared
    return float(shared / total)


def turn(image: NDArray[np.uint8], angle: float, size: int) -> tuple[NDArray[np.uint8], NDArray[np.float32]]:
    """The image turned counter-clockwise and fitted onto a square canvas, with the transform back to the image."""
    height, width = image.shape[:2]
    cos, sin = abs(np.cos(np.radians(angle))), abs(np.sin(np.radians(angle)))
    turned_width, turned_height = width * cos + height * sin, width * sin + height * cos
    scale = size / max(turned_width, turned_height)
    matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, scale)
    matrix[:, 2] += (turned_width * scale / 2 - width / 2, turned_height * scale / 2 - height / 2)
    canvas = cv2.warpAffine(image, matrix, (size, size))
    return canvas.astype(np.uint8, copy=False), cv2.invertAffineTransform(matrix).astype(np.float32)


def to_image(points: NDArray[np.float32], back: NDArray[np.float32]) -> NDArray[np.float32]:
    return (points @ back[:, :2].T + back[:, 2]).astype(np.float32)


def box_to_image(box: NDArray[np.float32], back: NDArray[np.float32], angle: float) -> NDArray[np.float32]:
    """The box around the same centre and of the same size, its sides swapped when the turn is nearer a quarter."""
    center = to_image(middle(box)[None], back)[0]
    extent = (box[2:] - box[:2]) * np.sqrt(abs(np.linalg.det(back[:, :2]))) / 2
    if abs(np.sin(np.radians(angle))) > abs(np.cos(np.radians(angle))):
        extent = extent[::-1]
    return np.concatenate([center - extent, center + extent]).astype(np.float32)


def groups(candidates: list[Candidate]) -> Iterator[tuple[float, list[Candidate]]]:
    """
    Faces turned about the same way share one pass, at the angle the best scoring of them asks for.

    A candidate that an earlier pass of the same round settled is left out of the passes after it.
    """
    left = sorted(candidates, key=lambda candidate: candidate.score, reverse=True)
    while left := [candidate for candidate in left if candidate.open]:
        angle = left[0].target
        members = [candidate for candidate in left if apart(candidate.target, angle) <= GROUP_TOLERANCE]
        left = [candidate for candidate in left if apart(candidate.target, angle) > GROUP_TOLERANCE]
        yield angle % 360.0, members


def pair(candidates: list[Candidate], seen: list[Candidate]) -> dict[int, int]:
    """Each candidate with the detection nearest to it that lies within its own size, the nearest pairs first."""
    distances = sorted(
        (float(np.linalg.norm(middle(candidate.box) - middle(found.box))), index, other)
        for index, candidate in enumerate(candidates)
        for other, found in enumerate(seen)
    )
    pairs: dict[int, int] = {}
    taken: set[int] = set()
    for distance, index, other in distances:
        reach = float(np.max(candidates[index].box[2:] - candidates[index].box[:2]))
        if distance < reach and index not in pairs and other not in taken:
            pairs[index] = other
            taken.add(other)
    return pairs


def retry_turned(
    image: NDArray[np.uint8],
    size: int,
    candidates: list[Candidate],
    kept: list[NDArray[np.float32]],
    detect: Detect,
    min_score: float,
    min_new_score: float,
) -> None:
    """
    Turns the image for the candidates that are not upright and detects again, until each is upright or lost.

    A candidate is accepted when it is seen upright with at least the minimum score, also in a pass that was made for
    other candidates. A turned pass shows more faces turned the same way: one that was no candidate, or was upright
    from the start, is added when it is upright there and reaches the score a face needs without a turn. A face that
    is already kept is left out of what a turned pass finds, so it is never added twice. Every candidate is left as it
    was last seen, in the coordinates of the image.
    """
    passes = 0
    for _ in range(MAX_TURNS):
        turning = [candidate for candidate in candidates if candidate.open and not candidate.upright]
        if not turning:
            return
        for angle, members in groups(turning):
            if passes == MAX_PASSES:
                return
            passes += 1
            canvas, back = turn(image, angle, size)
            scores, boxes, landmarks = detect(canvas)
            seen = [
                Candidate(box_to_image(box, back, angle), to_image(points, back), float(score), roll(points), angle)
                for score, box, points in zip(scores, boxes, landmarks)
            ]
            seen = [found for found in seen if all(overlap(found.box, box) <= DUPLICATE_IOU for box in kept)]
            waiting = [candidate for candidate in candidates if not candidate.accepted]
            pairs = pair(waiting, seen)
            turned = {id(member) for member in members}
            for index, candidate in enumerate(waiting):
                found = seen[pairs[index]] if index in pairs else None
                if id(candidate) not in turned:
                    needed = min_new_score if candidate.angle == 0.0 and candidate.upright else min_score
                    if found is not None and found.upright and found.score >= needed:
                        candidate.see(found)
                        candidate.open, candidate.accepted = False, True
                elif found is None:
                    candidate.open = False
                else:
                    candidate.see(found)
                    if candidate.upright:
                        candidate.open = False
                        candidate.accepted = candidate.score >= min_score
            paired = set(pairs.values())
            added = [
                found
                for index, found in enumerate(seen)
                if index not in paired and found.upright and found.score >= min_new_score
            ]
            for found in added:
                found.open, found.accepted = False, True
            kept.extend(candidate.box for candidate in waiting if candidate.accepted)
            kept.extend(found.box for found in added)
            candidates.extend(added)
