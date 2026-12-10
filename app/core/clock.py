"""A steady clock that keeps counting while the computer sleeps.

time.monotonic() stops while a Mac sleeps (it reads mach_absolute_time), and Linux's CLOCK_MONOTONIC stops
during suspend. Caches timed with it then think a snapshot from before a closed lid is still fresh: after
two hours asleep the worldwide aircraft were never refreshed, and every one had aged out (0 on the globe).
This clock counts sleep on both systems and, unlike the wall clock, never jumps back when the time is set.
"""

import sys
import time

if sys.platform == "darwin":
    _CLOCK = time.CLOCK_MONOTONIC  # macOS: counts sleep (CLOCK_UPTIME_RAW is the one that does not)
elif hasattr(time, "CLOCK_BOOTTIME"):
    _CLOCK = time.CLOCK_BOOTTIME  # Linux: CLOCK_MONOTONIC stops during suspend, BOOTTIME does not
else:
    _CLOCK = None


def monotonic() -> float:
    """Seconds on a clock that only moves forward and keeps moving through sleep."""
    return time.clock_gettime(_CLOCK) if _CLOCK is not None else time.monotonic()
