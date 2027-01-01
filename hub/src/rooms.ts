import type { Device } from './types.ts';

/** The devices people want to see. Groups and helpers only repeat what devices say. */
export const shown = (devices: Device[]) => devices.filter((d) => !d.hidden && !d.virtual);

/** One wall switch can have buttons for several rooms. This gives each room only its own part. */
export function splitByRoom(devices: Device[]): Device[] {
  return devices.flatMap((whole) => {
    const device = { ...whole, points: whole.points.filter((p) => !p.hidden) };
    const rooms = [...new Set(device.points.map((p) => p.room ?? device.room))];
    if (rooms.length === 0) return [device];
    return rooms.map((room) => ({
      ...device,
      room,
      points: device.points.filter((p) => (p.room ?? device.room) === room),
    }));
  });
}
