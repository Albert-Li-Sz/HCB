// Package web contains only the operator console. No keys, inventory or
// boot materials are embedded in the public web root.
package web

import "embed"

//go:embed index.html *.js *.css brand.png
var Files embed.FS
