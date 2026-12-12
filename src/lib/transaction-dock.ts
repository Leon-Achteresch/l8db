export const DOCK_PULL = 80;

export function dockIntent(docked: boolean, offsetX: number): boolean {
  return docked ? offsetX >= -DOCK_PULL : offsetX > DOCK_PULL;
}
