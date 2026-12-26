from pathlib import Path

import numpy as np

from immich_ml.config import settings
from immich_ml.models.base import InferenceModel
from immich_ml.models.constants import PET_MODEL_REVISIONS
from immich_ml.schemas import Options

# what ImageNet models are normalized with, for pixels from 0 to 255
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32) * 255
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32) * 255


class PinnedModel[O: Options](InferenceModel[O]):
    """A model of another organization, which has none of the revisions the settings name: it is always fetched at the
    commit it was tested at, and cached under it so that a later pin fetches again."""

    @property
    def repository(self) -> str:
        return f"open-noodle/{self.model_name}"

    @property
    def revision(self) -> str:
        return PET_MODEL_REVISIONS[self.model_name]

    @property
    def _cache_dir_default(self) -> Path:
        return settings.cache_folder / self.model_task.value / self.model_name / self.revision
