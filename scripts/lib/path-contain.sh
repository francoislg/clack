#!/bin/bash
# Path containment checks shared by the deploy and setup scripts. Source this file:
#
#   source "$(dirname "${BASH_SOURCE[0]}")/lib/path-contain.sh"
#
# Paths are compared as given (path-segment aware, no symlink resolution), so
# callers resolve them first when symlinks matter.

# True when $1 equals $2 or lies inside it.
path_within() {
    local child="${1%/}/" parent="${2%/}/"
    [ "${child#"$parent"}" != "$child" ]
}

# True when $1 and $2 are equal, or either lies inside the other.
paths_overlap() {
    path_within "$1" "$2" || path_within "$2" "$1"
}

# Stops when the credentials directory equals, lies inside, or contains the data
# directory.
#   require_secure_outside_data <secure dir> <data dir> <secure label> [hint]
# <secure label> names the setting in the message (e.g. GCE_SECURE_HOST_DIR); the
# optional [hint] is appended to it.
require_secure_outside_data() {
    local secure="$1" data="$2" label="$3" hint="${4:-}"
    if paths_overlap "$secure" "$data"; then
        echo -e "${RED:-}✗ ${label} (${secure}) must not equal, lie inside, or contain the data directory (${data}).${hint:+ ${hint}}${NC:-}"
        exit 1
    fi
}
