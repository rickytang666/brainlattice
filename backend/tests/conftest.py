import os

# set before any app import, and always, so a real database in the shell or backend/.env is never used
os.environ["DATABASE_URL"] = "postgresql://nobody:x@127.0.0.1:1/none"
