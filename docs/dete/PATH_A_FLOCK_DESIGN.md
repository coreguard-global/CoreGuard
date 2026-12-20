# Path A — OS flock Design (corrected, Phase 2.6 — design only, NOT implemented)

## Resource gate (binding)
Host free disk **74M** at design time. Compilation/worktree creation is **prohibited** until ≥1–2 GB genuinely free is confirmed. This document authorizes nothing.

## Core corrections vs Phase 2.2/2.5
1. **Lock the ledger inode itself.** Open `ledger.jsonl` once (`O_RDWR|O_CREAT|O_APPEND|O_CLOEXEC`); all flock operations target **that fd**. There is no `.lock` sidecar, no claim file, no heartbeat, no PID ownership, no stale deletion, no rename takeover — those primitives are retired.
2. **Inode identity pinned:** at open, `fstat` the fd and record `(dev, ino)`; every append re-`fstat`s and refuses if identity changed (guards against external replace/recreate while descriptors are open — the classic unlink race). **Ledger rotation: PROHIBITED in this phase** (no rename/replace of a live ledger; rotation requires a future two-phase protocol).
3. **FD lifecycle:** owner process holds the only fd; `O_CLOEXEC` set so `spawn`ed children do **not** inherit it (fork-shared fds would extend lock lifetime past owner death — explicitly prevented; children must open+flock themselves). Unexpected close mid-section → next append re-validates identity + re-acquires flock before writing, else fails closed.

## Native helper interface (narrowest possible)
Single C file (~80 lines), one export, no other functionality:
```c
// dete_flock(fd, LOCK_EX|LOCK_NB) -> 0 ok | EWOULDBLOCK | errno
// dete_funlock(fd)                -> 0 ok | errno
int dete_flock(int fd, int exclusive_timeout_ms); // wraps flock(2) with poll-on-EWOULDBLOCK
int dete_funlock(int fd);
```
JS binding surface: `tryLock(fd, timeoutMs) -> bool`, `unlock(fd) -> void`. No logging, no parsing, no policy — policy (epoch/token) stays in JS. Built per-platform; Windows: `LockFileEx` variant is a **separate, NOT_VERIFIED** implementation (not designed here).

## Critical-section pseudocode (complete)
```
fd = open(ledger, O_RDWR|O_CREAT|O_APPEND|O_CLOEXEC); ident = fstat(fd)
flock(fd, EX, timeout)                       // kernel serializes; crash ⇒ kernel releases
try:
  assert fstat(fd).identity == ident         // replacement/recreate guard
  tail = readAndValidateChain(fd)            // torn tail ⇒ truncate to last valid hash (quarantine)
  assert epoch/token policy (sidecar meta record or tail record)
  rec = seal(next seq, prevHash, epoch, token, body)
  writeAll(fd, rec.line)                     // complete record, one write loop
  fsync(fd); fsync(dirfd)                    // file + directory durability
  readback: pread tail line, hash-compare    // refuse success on mismatch
finally:
  flock(fd, UN)                              // unlock BEFORE close; close also releases
```
Failure taxonomy: crash before write → nothing durable, safe retry. Crash during write → torn tail detected → op UNKNOWN. Crash after fsync, before return → outcome durable, caller sees timeout → reconcile by opKey, **never blind retry**. fsync/readback failure → fail closed, record outcome UNKNOWN only via a subsequent successful append… (if the ledger itself is unwritable, stop — do not fake an outcome record).

## Compatibility
Existing records (pre-2.6) verify unchanged: `epoch`/`holderToken` fields already in the hash body (nullable for legacy rows); new protocol only changes *how* appends are serialized. Historical records are never rewritten; torn-tail quarantine appends a `quarantine` marker record rather than editing bytes in place.

## Test matrix (required at implementation)
A1–A4 + MP1–MP5 + CB1–CB5 re-runs against flock build; steal-during-append (delay injected between validate and write is impossible by construction — prove by contention timing); SIGKILL holder mid-section → next acquirer proceeds, epoch+1; fork-inheritance probe (child must block); inode-swap attack (external rename+recreate → identity check refuses); torn-tail recovery; restart storm ×50 with epoch monotonicity; Python verifier unchanged must still agree.

## Build/disk requirements (minimums for the implementation phase)
≥1–2 GB free disk; `cc` + POSIX headers (present on this host class); distribution decision for the compiled helper (in-tree build at install vs prebuilds) — **unresolved, founder choice**; per-platform CI incl. a Windows variant design if Windows support is claimed (currently NOT_VERIFIED there).

## Unresolved assumptions (explicit)
POSIX flock semantics on the target filesystem (local ext4-class assumed; NFS weakens to advisory/broken — prohibited target); fsync durability as documented by the filesystem; single-host scope (multi-host = Path C/consensus territory, NOT_BUILT); Node child_process inheritable-fd behavior follows O_CLOEXEC (verify per Node version at implementation).
