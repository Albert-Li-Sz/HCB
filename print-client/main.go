// Standalone client retained for existing Hydro installations.
package main

import "github.com/Albert-Li-Sz/HCB/print-client/engine"

var version = "dev"

func main() { engine.RunCLI(version) }
