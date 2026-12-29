export type Channel = 'preview' | 'stable';

export interface ChannelStatus {
    channel: Channel;
    state: 'pending' | 'ready' | 'frozen' | 'invalid' | 'missing' | 'ended';
    version?: string; checkedAt?: number; by?: number; frozenAt?: number;
    message: string; canFreeze: boolean; canRelease: boolean;
}
export interface CCVersionStatus {
    enabled: boolean; serverAt: number; beginAt: number; endAt: number; opensAt: number;
    channels: ChannelStatus[];
}
export type CCVersionChange = { channel: Channel; beginAt: number } & (
    { action: 'freeze' } | { action: 'release'; frozenAt: number }
);
