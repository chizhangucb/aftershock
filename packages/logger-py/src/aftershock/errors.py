class AftershockError(Exception):
    """Base class. The message is written for the person at the robot."""


class FrameError(AftershockError, ValueError):
    """A frame or an episode end that does not match docs/schema.md."""


class DatasetError(AftershockError):
    """A LeRobot dataset on disk that cannot be read or does not fit."""


class BundleError(AftershockError):
    """An episode bundle that cannot be built from its dataset."""
