import json
import logging
import sys
import os
import traceback
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Dict

# custom success level (between info and warning)
SUCCESS_LEVEL_NUM = 25
logging.addLevelName(SUCCESS_LEVEL_NUM, "SUCCESS")

def success(self, message, *args, **kws):
    if self.isEnabledFor(SUCCESS_LEVEL_NUM):
        self._log(SUCCESS_LEVEL_NUM, message, args, **kws)

logging.Logger.success = success

# ids of the queue task being handled; asyncio tasks and to_thread copy it, a plain threading.Thread doesn't
_task_fields: ContextVar[Dict[str, Any]] = ContextVar("task_fields", default={})


@contextmanager
def task_log_fields(**fields: Any):
    """adds these fields to every json log entry written inside the block"""
    token = _task_fields.set({name: value for name, value in fields.items() if value is not None})
    try:
        yield
    finally:
        _task_fields.reset(token)


def log_job_failed(error: BaseException):
    """the single error entry for a job that won't be retried"""
    from core.errors import describe_error

    logging.getLogger("jobs").error(
        f"job failed: {describe_error(error)}", exc_info=error, extra={"event": "job_failed"}
    )


# errors from these modules can quote the ai provider, its reply, or the pdf text we sent
_QUOTING_MODULES = ("pydantic_ai.", "openai", "anthropic", "google.genai.", "pydantic_core.")


def _traceback_without_messages(causes: list[BaseException]) -> str:
    return "\n\n".join(
        "Traceback (most recent call last):\n"
        + "".join(traceback.format_tb(e.__traceback__))
        + f"{type(e).__module__}.{type(e).__qualname__}"
        for e in reversed(causes)
    )


class CloudJsonFormatter(logging.Formatter):
    """one json object per record, in the shape cloud logging and error reporting read"""

    def format(self, record):
        entry = {
            "severity": "NOTICE" if record.levelno == SUCCESS_LEVEL_NUM else record.levelname,
            "message": record.getMessage(),
            "logger": record.name,
            **_task_fields.get(),
        }
        if hasattr(record, "event"):
            entry["event"] = record.event
        if record.exc_info:
            # error reporting emails about any entry with a stack_trace, so one that isn't an error uses another name
            field = "stack_trace" if record.levelno >= logging.ERROR else "traceback"
            entry[field] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str)

    def formatException(self, ei):
        from core.errors import iter_causes

        causes = list(iter_causes(ei[1]))
        # every message goes, since an error that wraps a quoting one can repeat it
        if any(type(e).__module__.startswith(_QUOTING_MODULES) for e in causes):
            return _traceback_without_messages(causes)
        return super().formatException(ei)

class LowercaseColorFormatter(logging.Formatter):
    """
    custom formatter providing ansi colors in a clean, lowercase, emoji-free format, for local runs.
    """
    
    # ansi escape codes
    GREY = "\x1b[38;20m"
    BLUE = "\x1b[34;20m"
    GREEN = "\x1b[32;20m"
    YELLOW = "\x1b[33;20m"
    RED = "\x1b[31;20m"
    BOLD_RED = "\x1b[31;1m"
    RESET = "\x1b[0m"

    format_str = "%(asctime)s | %(levelname)-7s | %(name)s | %(message)s"

    def get_formats(self):
        return {
            logging.DEBUG: self.GREY + self.format_str + self.RESET,
            logging.INFO: self.BLUE + self.format_str + self.RESET,
            SUCCESS_LEVEL_NUM: self.GREEN + self.format_str + self.RESET,
            logging.WARNING: self.YELLOW + self.format_str + self.RESET,
            logging.ERROR: self.RED + self.format_str + self.RESET,
            logging.CRITICAL: self.BOLD_RED + self.format_str + self.RESET
        }

    def format(self, record):
        # apply color based on original levelno
        formats = self.get_formats()
        log_fmt = formats.get(record.levelno, self.format_str)
        
        formatter = logging.Formatter(log_fmt, datefmt="%H:%M:%S")
        
        # force result string to be lowercase
        formatted = formatter.format(record)
        return formatted.lower()

def setup_logger():
    """
    configures the root logger: json on cloud run, the ansi lowercase formatter elsewhere.
    call this once at application startup.
    """
    root_logger = logging.getLogger()
    
    # clear existing handlers to avoid duplicates
    if root_logger.hasHandlers():
        root_logger.handlers.clear()
        
    root_logger.setLevel(logging.INFO)

    console_handler = logging.StreamHandler(sys.stdout)
    # cloud run always sets K_SERVICE
    on_cloud_run = bool(os.getenv("K_SERVICE"))
    console_handler.setFormatter(CloudJsonFormatter() if on_cloud_run else LowercaseColorFormatter())
    
    root_logger.addHandler(console_handler)

    if on_cloud_run:
        # uvicorn attaches its own plain-text handlers before it imports the app
        for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
            uvicorn_logger = logging.getLogger(name)
            uvicorn_logger.handlers.clear()
            uvicorn_logger.propagate = True
        # cloud run already logs every request
        logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    
    # quiet down noisy third-party loggers
    logging.getLogger("urllib3").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("botocore").setLevel(logging.WARNING)
    logging.getLogger("fastapi").setLevel(logging.INFO)
