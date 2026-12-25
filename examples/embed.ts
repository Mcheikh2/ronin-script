/**
 * Embedding Ronin Script in a host program: compile once, grant capabilities, then give the script a
 * fixed fuel budget per game tick. A script that thinks too long loses its turn instead of freezing the
 * host. The world is the mock grid in world.ts, written for these examples.
 *
 *   node examples/embed.ts
 */
import { compile, formatDiagnostic, formatRuntimeError, LinkError, VM } from "../src/index.ts";
import { GridWorld } from "./world.ts";

const SCRIPT = `
use sense, act

let visits = {}

fn key(x, y) { return str(x) + "," + str(y) }

// Called by the host once per tick.
fn tick() {
  let view = sense()
  let here = key(view.x, view.y)
  visits[here] = get(visits, here, 0) + 1
  let best = nil
  let bestScore = -1000
  for d in ["north", "east", "south", "west"] {
    let cell = view[d]
    if cell.wall { continue }
    let score = 0 - get(visits, key(cell.x, cell.y), 0)
    if cell.food { score += 10 }
    if score > bestScore {
      bestScore = score
      best = d
    }
  }
  if best != nil { act(best) }
}
`;

const FUEL_PER_TICK = 400;

const compiled = compile(SCRIPT, { name: "agent.ronin" });
if (!compiled.ok) {
  for (const d of compiled.diagnostics) console.error(formatDiagnostic(compiled.source, d));
  process.exit(1);
}

const world = new GridWorld(7);
let vm: VM;
try {
  vm = new VM(compiled.program, {
    fuel: 10_000, // for the top level, which only defines things
    memoryLimit: 64 * 1024,
    capabilities: world.capabilities(),
  });
} catch (e) {
  // Thrown when the script uses a capability the host did not grant.
  if (e instanceof LinkError) {
    for (const d of e.diagnostics) console.error(formatDiagnostic(compiled.program.source, d));
    process.exit(1);
  }
  throw e;
}

const top = vm.run();
if (top.status !== "done") throw new Error(`top level: ${top.status}`);

let lostTurns = 0;
for (let t = 0; t < 40; t++) {
  vm.setFuel(FUEL_PER_TICK);
  const r = vm.call("tick");
  if (r.status === "out_of_fuel") {
    vm.abort(); // the turn is lost; globals keep their values
    lostTurns++;
  } else if (r.status === "error" && r.error) {
    console.error(formatRuntimeError(compiled.program.source, r.error));
    process.exit(1);
  }
}

console.log(world.rows().join("\n"));
console.log(`\n40 ticks of ${FUEL_PER_TICK} fuel: ${world.moves} moves, ${world.eaten} food eaten, ${lostTurns} turns lost to the budget.`);
console.log(`Fuel used in all: ${vm.fuelUsed}. Reachable script memory: ${vm.measureMemory()} model bytes.`);
