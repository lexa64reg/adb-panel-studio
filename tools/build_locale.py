"""Rebuild only the Android locale helper."""
from build_ethernet import main


if __name__ == "__main__":
    main("locale", "LocaleCtl")
