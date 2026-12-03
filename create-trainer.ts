// Usage: pnpm trainer <username> <password>
import { supabaseAuth } from "./auth.ts";
import { loadConfig } from "./config.ts";

const [username, password] = process.argv.slice(2);
if (username === undefined || password === undefined || password.length < 6) {
  process.stderr.write("usage: pnpm trainer <username> <password of 6+ characters>\n");
  process.exit(2);
}
const error = await supabaseAuth(loadConfig().auth).createTrainer(username, password);
if (error !== null) {
  process.stderr.write(`trainer not created: ${error}\n`);
  process.exit(1);
}
process.stdout.write(`trainer ${username} created\n`);
