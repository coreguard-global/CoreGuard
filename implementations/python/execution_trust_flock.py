#!/usr/bin/env python3
"""Hold a POSIX advisory flock on a persistent lock file for an atomic log.

The lock file is opened with O_CREAT but never unlinked. Keeping the same
inode for the lifetime of the lock path prevents the classic stale-lock race
where a waiter removes a lock file that a new owner has already replaced.

Protocol (line based):
  parent -> child:  UNLOCK
  child  -> parent: LOCKED   (only after LOCK_EX has been acquired)

If the parent exits or closes stdin, EOF releases the lock in the kernel.
"""

import fcntl
import os
import sys


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: execution_trust_flock.py <lock-path>", file=sys.stderr)
        return 2
    lock_path = sys.argv[1]
    parent = os.path.dirname(os.path.abspath(lock_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        sys.stdout.write("LOCKED\n")
        sys.stdout.flush()
        for line in sys.stdin:
            if line.strip() == "UNLOCK":
                break
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
