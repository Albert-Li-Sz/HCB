// Capture sockets already receive a status request every 15s. Fold duplicate
// replies while preserving immediate changes and a 45s offline threshold.
export class CaptureHeartbeat {
    private key: string | undefined;
    private at = 0;
    private active?: Promise<void>;
    private pending?: { key: string; at: number; write: (changed: boolean) => Promise<void> };

    report(key: string, at: number, write: (changed: boolean) => Promise<void>) {
        if (!this.active && key === this.key && at >= this.at && at - this.at < 12000) return;
        this.pending = { key, at, write };
        return this.active ||= this.flush();
    }

    private async flush() {
        try {
            while (this.pending) {
                const { key, at, write } = this.pending;
                this.pending = undefined;
                const changed = this.key !== key;
                if (!changed && at >= this.at && at - this.at < 12000) continue;
                try {
                    await write(changed);
                } catch (error) {
                    // A newer report can already be waiting on this write.
                    // Retry with its full state even if it matches the last good key.
                    this.key = undefined;
                    if (this.pending) continue;
                    throw error;
                }
                this.key = key;
                this.at = at;
            }
        } finally { this.active = undefined; }
    }
}
