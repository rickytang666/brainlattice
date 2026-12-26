from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, declarative_base
from core.config import get_settings

settings = get_settings()

engine_kwargs = {
    "pool_size": 5,
    "max_overflow": 10,
    "pool_pre_ping": True
}

def _keep_first_line_only(context):
    # postgres quotes row values on the lines after its message, which hide_parameters doesn't cover
    if getattr(context.original_exception, "pgcode", None) is None:
        return
    for error in (context.original_exception, context.sqlalchemy_exception):
        if error is not None and error.args:
            error.args = (str(error.args[0]).split("\n", 1)[0], *error.args[1:])

def create_private_engine(url: str, **kwargs):
    """an engine whose errors leave out query values and the rows postgres quotes, which can hold pdf or note text"""
    private_engine = create_engine(url, hide_parameters=True, **kwargs)
    event.listen(private_engine, "handle_error", _keep_first_line_only)
    return private_engine

# pooled connection for neon or local postgres
engine = create_private_engine(settings.DATABASE_URL, **engine_kwargs)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

def get_db():
    """fastapi dependency for database sessions"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
