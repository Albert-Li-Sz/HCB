//go:build !linux

package seatnetwork

import (
	"context"
	"errors"
	"os"

	"hcb/deploy/internal/model"
)

func owned(info os.FileInfo) bool { return info.Mode().Perm()&0022 == 0 }

// Serve is only supported in installed Linux workstations.
func Serve(context.Context, func(context.Context, model.Plan) error) error {
	return errors.New("seat networking requires Linux")
}
