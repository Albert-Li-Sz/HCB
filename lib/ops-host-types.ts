/** Byte counts are in B, rates in B/s and percentages in [0, 100]. Unknown readings are null. */
export interface HostCapacityStats {
    usedBytes: number | null;
    totalBytes: number | null;
    /** Space available to applications. Reserved filesystem blocks are excluded. */
    availableBytes: number | null;
    usagePercent: number | null;
    reason: string | null;
}

export interface HostGpuStats {
    model: string;
    usagePercent: number | null;
    memoryUsedBytes: number | null;
    memoryTotalBytes: number | null;
    temperatureC: number | null;
    reason: string | null;
}

export interface HostStats {
    /** Unix time in milliseconds. */
    sampledAt: number;
    /** Operator label or an opaque tag. Never a raw hostname or IP address. */
    nodeLabel?: string;
    uptimeSeconds: number | null;
    platform: string;
    scope: 'system' | 'container';
    scopeNote: string | null;
    cpu: {
        usagePercent: number | null;
        cores: number | null;
        /** 1, 5 and 15 minute load averages. */
        load: [number, number, number] | null;
        reason: string | null;
    };
    memory: HostCapacityStats;
    /** Filesystem containing Hydro's working directory. */
    disk: HostCapacityStats;
    /** Aggregate visible non-loopback interfaces. No interface names or addresses. */
    network: {
        rxBytes: number | null;
        txBytes: number | null;
        rxBytesPerSecond: number | null;
        txBytesPerSecond: number | null;
        reason: string | null;
    };
    gpus: HostGpuStats[];
    gpuReason: string | null;
}
