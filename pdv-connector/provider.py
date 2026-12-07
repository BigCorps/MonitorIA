"""Shared PDV provider boundary. Only locally installed, explicitly registered
adapters may run; remote configuration cannot load a module or supply SQL.
"""
from dataclasses import dataclass
from typing import Callable, Protocol, Mapping
import re

@dataclass(frozen=True)
class Provider:
    key: str
    engine: str
    revision: str
    reader_factory: Callable

class Registry:
    def __init__(self, providers):
        self._providers = {}
        for provider in providers:
            if not re.fullmatch(r"[a-z][a-z0-9_-]{0,39}", provider.key):
                raise ValueError("invalid provider")
            if provider.key in self._providers:
                raise ValueError("duplicate provider")
            self._providers[provider.key] = provider

    def resolve(self, key, revision):
        provider = self._providers.get(key)
        if provider is None or provider.revision != revision:
            raise ValueError("provider_not_installed_or_revision_mismatch")
        return provider

    def inventory(self):
        return tuple((p.key, p.engine, p.revision) for p in self._providers.values())

def builtins():
    from syndata_reader import SyndataReader
    return Registry([Provider("syndata", "firebird", "pilot-1", SyndataReader)])

@dataclass(frozen=True)
class Record:
    branch: str
    sale_id: str
    data: Mapping

@dataclass(frozen=True)
class Page:
    records: tuple
    next_cursor: str

class Reader(Protocol):
    """Provider-specific reads from a bounded, consistent read-only snapshot.
    Cursor is opaque to the shared runtime. A reader may repeat records.
    """
    def read(self, cursor: str | None) -> Page: ...
    def classify(self, record: Record, previous: dict | None) -> dict: ...
