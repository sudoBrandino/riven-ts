# VFS playback bench

Mounts the VFS of this checkout with real FUSE over a fake CDN on loopback and
checks every byte that is read. No database, Redis or outside network.
Needs Linux with `/dev/fuse`, `fusermount`, Node 24 and Python 3. Not for merging.

    pnpm install --frozen-lockfile
    bash apps/riven/bench/run.sh result                  # all scenarios, about 1 min
    SOAK_MINUTES=60 bash apps/riven/bench/run.sh soak soak
