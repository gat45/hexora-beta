"""CPH2747, HX64 ABI 8, 16K context. Validation only, never resize the cache."""


def expected_window(k, fixed=None):
    if k not in (2, 3, 4, 5):
        raise ValueError("unsupported draft cap")
    if fixed is not None:
        if fixed <= 0:
            raise ValueError("invalid fixed window")
        return fixed
    return 80 if k == 2 else 76
