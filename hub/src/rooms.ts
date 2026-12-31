import type { Device } from './types.ts';

/** One wall switch can have buttons for several rooms. This gives each room only its own part. */
export function splitByRoom(devices: Device[]): Device[] {
  return devices.flatMap((device) => {
    const rooms = [...new Set(device.points.map((p) => p.room ?? device.room))];
    if (rooms.length === 0) return [device];
    return rooms.map((room) => ({
      ...device,
      room,
      points: device.points.filter((p) => (p.room ?? device.room) === room),
    }));
  });
}
