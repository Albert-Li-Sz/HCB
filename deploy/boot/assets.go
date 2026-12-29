// Package boot contains the runtime hooks added to the network initramfs.
// Existing USB installation media and their boot entries remain unchanged.
package boot

import _ "embed"

//go:embed hcb
var CasperHook []byte
