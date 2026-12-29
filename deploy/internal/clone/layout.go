package clone

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"strings"
)

var le = binary.LittleEndian

func (l Layout) validate() error {
	if (l.Sector != 512 && l.Sector != 4096) || l.Size < 1<<30 || l.Size > maxDisk || l.Size%int64(l.Sector) != 0 {
		return errors.New("unsupported disk capacity or logical sector size")
	}
	ids := map[string]bool{"00000000-0000-0000-0000-000000000000": true}
	for _, id := range []string{l.ID, l.ESP.ID, l.Root.ID, l.Root.UUID} {
		if !guid.MatchString(id) || ids[id] {
			return errors.New("invalid or repeated image GUID")
		}
		ids[id] = true
	}
	if !fatID.MatchString(l.ESP.UUID) || l.ESP.UUID == "0000-0000" {
		return errors.New("invalid FAT volume ID")
	}
	for _, p := range []Partition{l.Root, l.ESP} {
		if p.Number < 1 || p.Number > 128 || p.Offset < 1<<20 || p.Offset%4096 != 0 ||
			p.Size < 32<<20 || p.Size%4096 != 0 || p.Size > l.Size-(16<<10)-int64(l.Sector)-p.Offset {
			return errors.New("partition boundary outside the approved layout")
		}
	}
	if l.ESP.Number == l.Root.Number || l.ESP.Size > 4<<30 ||
		(l.Root.Offset < l.ESP.Offset+l.ESP.Size && l.ESP.Offset < l.Root.Offset+l.Root.Size) {
		return errors.New("overlapping partitions or unsupported EFI partition")
	}
	return nil
}

func (l Layout) partitions() [2]Partition {
	if l.ESP.Offset < l.Root.Offset {
		return [2]Partition{l.ESP, l.Root}
	}
	return [2]Partition{l.Root, l.ESP}
}

// Validate basic filesystem identities again when ingesting the image. The
// encoder enforces the same checks after rebuilding the two filesystems.
func (l Layout) checkStart(p Partition, block []byte) error {
	if len(block) < 4096 {
		return io.ErrUnexpectedEOF
	}
	if p == l.Root {
		sb := block[1024:]
		id, _ := hex.DecodeString(strings.ReplaceAll(p.UUID, "-", ""))
		if le.Uint16(sb[56:]) != 0xef53 || !bytes.Equal(id, sb[104:120]) ||
			le.Uint32(sb[24:]) != 2 || le.Uint16(sb[58:])&1 == 0 {
			return errors.New("expected a clean 4K ext4 filesystem with the declared UUID")
		}
		count := uint64(le.Uint32(sb[4:])) | uint64(le.Uint32(sb[336:]))<<32
		if count != uint64(p.Size/4096) {
			return errors.New("ext4 size does not match the partition")
		}
		return nil
	}
	id := fmt.Sprintf("%04X-%04X", le.Uint16(block[69:]), le.Uint16(block[67:]))
	if p.UUID != id || string(block[82:90]) != "FAT32   " || le.Uint16(block[510:]) != 0xaa55 ||
		int(le.Uint16(block[11:])) != l.Sector || int64(le.Uint32(block[32:])) != p.Size/int64(l.Sector) {
		return errors.New("expected FAT32 EFI partition matching the declared volume")
	}
	return nil
}

// GPT stores the first three GUID fields little-endian. Callers pass IDs
// checked by validate or constants from the UEFI and Linux specifications.
func gptID(guid string) []byte {
	id, _ := hex.DecodeString(strings.ReplaceAll(guid, "-", ""))
	id[0], id[1], id[2], id[3] = id[3], id[2], id[1], id[0]
	id[4], id[5], id[6], id[7] = id[5], id[4], id[7], id[6]
	return id
}

const (
	efiType  = "c12a7328-f81f-11d2-ba4b-00a0c93ec93b"
	rootType = "0fc63daf-8483-4772-8e79-3d69d8477de4"
)

// table creates a fresh protective MBR and both GPT copies from checked
// metadata. It never imports the source disk's boot code or unused sectors.
// The first table deliberately omits the ESP until provisioning succeeds.
func (l Layout) table(withESP bool) (primary, backup []byte) {
	sector := int64(l.Sector)
	last := l.Size/sector - 1
	entries := make([]byte, 128*128)
	n := int64(len(entries)) / sector
	add := func(p Partition, kind string) {
		entry := entries[(p.Number-1)*128:]
		copy(entry, gptID(kind))
		copy(entry[16:], gptID(p.ID))
		le.PutUint64(entry[32:], uint64(p.Offset/sector))
		le.PutUint64(entry[40:], uint64((p.Offset+p.Size)/sector-1))
	}
	add(l.Root, rootType)
	if withESP {
		add(l.ESP, efiType)
	}
	header := func(current, other, table int64) []byte {
		h := make([]byte, sector)
		copy(h, "EFI PART")
		le.PutUint32(h[8:], 0x10000)
		le.PutUint32(h[12:], 92)
		le.PutUint64(h[24:], uint64(current))
		le.PutUint64(h[32:], uint64(other))
		le.PutUint64(h[40:], uint64(2+n))
		le.PutUint64(h[48:], uint64(last-n-1))
		copy(h[56:], gptID(l.ID))
		le.PutUint64(h[72:], uint64(table))
		le.PutUint32(h[80:], 128)
		le.PutUint32(h[84:], 128)
		le.PutUint32(h[88:], crc32.ChecksumIEEE(entries))
		le.PutUint32(h[16:], crc32.ChecksumIEEE(h[:92]))
		return h
	}
	mbr := make([]byte, sector)
	mbr[448], mbr[450] = 2, 0xee
	mbr[451], mbr[452], mbr[453] = 0xff, 0xff, 0xff
	le.PutUint32(mbr[454:], 1)
	le.PutUint32(mbr[458:], uint32(min(last, 1<<32-1)))
	le.PutUint16(mbr[510:], 0xaa55)
	return bytes.Join([][]byte{mbr, header(1, last, 2), entries}, nil),
		append(entries, header(last, 1, last-n)...)
}
