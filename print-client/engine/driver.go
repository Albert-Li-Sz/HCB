// Package engine provides the native print drivers used by the CLI and HCB Desktop.
package engine

import "errors"

// Desktop never enables the CLI's file-printer switch.
func List() ([]SysPrinter, error)               { return listPrinters() }
func ParseCode(code string) (Connection, error) { return parseCode(code) }

func Sample() Job { return sampleJob() }

// Submit returns when the OS spooler accepts the job, not when paper comes out.
func Submit(printer string, job Job) error {
	if printer == "" {
		return errors.New("请选择打印机")
	}
	if job.Kind == "receipt" {
		return printReceipt(printer, job)
	}
	if job.Receipt != nil {
		return errors.New("任务类型与内容不一致")
	}
	return printOn(printer, job, A4)
}

func (b *Balancer) Slots(ps []SysPrinter, prefs map[string]Preference) int {
	return b.available(ps, prefs)
}

// Destination refuses an unavailable explicit destination. In particular a
// thermal ticket must never fall back to an arbitrary document printer.
func (b *Balancer) Destination(j Job, ps []SysPrinter, prefs map[string]Preference) (string, bool) {
	if j.Kind != "receipt" && j.Printer == "" {
		return b.pick(ps, prefs)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.restingNow(j.Printer) {
		return "", false
	}
	for _, p := range ps {
		if p.Name != j.Printer || p.Status == "offline" || p.Status == "paused" || p.Status == "error" {
			continue
		}
		pref := prefs[p.Name]
		if pref.Enabled && (pref.Kind == "receipt") == (j.Kind == "receipt") {
			return p.Name, true
		}
	}
	return "", false
}
