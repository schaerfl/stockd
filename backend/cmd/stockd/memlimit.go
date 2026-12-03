package main

import (
	"log"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
)

// applyMemoryLimit sets the Go runtime's soft memory limit to 80% of the
// container's cgroup v2 memory limit, unless GOMEMLIMIT is set explicitly.
// Without it the GC targets twice the live heap and can let short-lived
// argon2 buffers (64 MiB each) pile up past the pod limit and get OOM-killed.
func applyMemoryLimit() {
	if os.Getenv("GOMEMLIMIT") != "" {
		return // the runtime already honours it
	}
	raw, err := os.ReadFile("/sys/fs/cgroup/memory.max")
	if err != nil {
		return // not in a cgroup v2 container (e.g. local dev)
	}
	v := strings.TrimSpace(string(raw))
	if v == "max" {
		return
	}
	limit, err := strconv.ParseInt(v, 10, 64)
	if err != nil || limit <= 0 {
		return
	}
	soft := limit / 10 * 8
	debug.SetMemoryLimit(soft)
	log.Printf("[stockd] memory limit %d MiB from cgroup, GC soft limit %d MiB", limit>>20, soft>>20)
}
