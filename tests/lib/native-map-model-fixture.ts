import type { ResolvedBlockModel, ModelFace } from "../../src/lib/native-map/model-resolver.ts";

export function cubeModel(tint: [number, number, number] = [1, 1, 1]): ResolvedBlockModel {
  const sides: [NonNullable<ModelFace["cullface"]>, number[], [number, number, number]][] = [
    ["east", [1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1], [1, 0, 0]],
    ["west", [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 0, 0], [-1, 0, 0]],
    ["up", [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0], [0, 1, 0]],
    ["down", [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], [0, -1, 0]],
    ["south", [1, 0, 1, 1, 1, 1, 0, 1, 1, 0, 0, 1], [0, 0, 1]],
    ["north", [0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0], [0, 0, -1]],
  ];
  return { faces: sides.map(([cullface, positions, normal]) => ({ cullface, positions, normal, uv: [0, 1, 0, 0, 1, 0, 1, 1], atlas: [.25, .5, .125, .125], tint, emissive: 0 })), occluding: true, invisible: false, fallback: false };
}

export const fixtureAssets = {
  revision: "a".repeat(64),
  resolver: { resolve(name: string): ResolvedBlockModel {
    return name.endsWith(":air") ? { faces: [], occluding: false, invisible: true, fallback: false } : cubeModel([.9, .75, .2]);
  } },
};
