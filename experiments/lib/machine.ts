import os from "node:os";

export interface Machine {
  readonly cpu: string;
  readonly logicalCores: number;
  readonly memoryGiB: number;
  readonly os: string;
  readonly node: string;
  readonly v8: string;
  readonly arch: string;
}

/** The machine the numbers were measured on, as Node reports it. */
export function machine(): Machine {
  const cpus = os.cpus();
  return {
    cpu: (cpus[0]?.model ?? "unknown").trim(),
    logicalCores: cpus.length,
    memoryGiB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
    os: `${os.version()} (${os.type()} ${os.release()})`,
    node: process.version,
    v8: process.versions.v8,
    arch: process.arch,
  };
}
