import { getPool } from "../db.js";
import { migrate } from "../migrate.js";
import { saveUser } from "../users.js";

// Usage: npm run create-user -- "Name" email@example.com 'a-strong-password'
const [name, email, password] = process.argv.slice(2);
if (!name || !email || !password) {
  console.error('Usage: npm run create-user -- "Name" email@example.com "password"');
  process.exit(1);
}
if (password.length < 8) {
  console.error("Password must have at least 8 characters.");
  process.exit(1);
}

await migrate();
await saveUser(name, email, password);
console.log(`User ${email} saved.`);
await getPool().end();
