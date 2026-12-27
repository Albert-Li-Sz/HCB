//go:build !linux

package main

import "os"

// The Windows installation is provisioned with administrator-controlled ACLs.
// The local drive and executable checks are performed separately.
func trustedRoomHandoffFile(_ string, _ os.FileInfo) bool { return true }
