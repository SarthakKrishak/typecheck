// Reads a CMU clip as world rotations + joint positions at a fixed rate.
import * as T from "three";
import { readBvh } from "./fbx-node.mjs";
export const FPS = 30;
export function loadMocap(file) {
  const { skeleton, clip } = readBvh(file);
  const root = skeleton.bones[0];
  const byName = new Map(skeleton.bones.map((b) => [b.name, b]));
  const tracks = clip.tracks.map((t) => ({ t, bone: byName.get(t.name.split(".")[0]), pos: t.name.endsWith("position"), at: t.createInterpolant() }));
  root.updateMatrixWorld(true);
  const rest = new Map(skeleton.bones.map((b) => [b.name, b.getWorldPosition(new T.Vector3())]));
  const pose = (time) => {
    for (const { bone, pos, at } of tracks) {
      const v = at.evaluate(time);
      if (pos) { if (bone === root) bone.position.fromArray(v); } else bone.quaternion.fromArray(v);
    }
    root.updateMatrixWorld(true);
  };
  return {
    duration: clip.duration, rest, pose,
    p: (n) => byName.get(n).getWorldPosition(new T.Vector3()),
    q: (n) => byName.get(n).getWorldQuaternion(new T.Quaternion()),
  };
}
