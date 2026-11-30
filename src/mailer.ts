import { config } from "./config.js";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** MAIL_FROM can be a bare address or "Name <address>". The display name is always Anotô. */
function fromHeader(): string {
  const from = config.mail.from.trim();
  return from.includes("<") ? from : `Anotô <${from}>`;
}

export async function sendPasswordResetEmail(to: string, name: string, link: string): Promise<void> {
  if (!config.mail.configured) {
    if (config.mail.logResetLinks) console.log(`[mail] password reset link for ${to}: ${link}`);
    else console.warn("[mail] RESEND_API_KEY / MAIL_FROM are not configured; password reset email not sent");
    return;
  }
  const safeName = escapeHtml(name);
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1f1a26">
  <h2 style="margin:0 0 12px;color:#6a3fa0">Anotô</h2>
  <p>Oi, ${safeName}. Recebemos um pedido para redefinir a sua senha.</p>
  <p><a href="${link}" style="display:inline-block;background:#6a3fa0;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">Criar nova senha</a></p>
  <p style="color:#6c6578;font-size:14px">O link vale por 30 minutos e só pode ser usado uma vez. Se o botão não funcionar, copie este endereço no navegador:<br>${link}</p>
  <p style="color:#6c6578;font-size:14px">Se você não pediu isso, é só ignorar este e-mail. Sua senha continua a mesma.</p>
</div>`;
  const text = `Oi, ${name}. Recebemos um pedido para redefinir a sua senha do Anotô.\n\nCrie uma nova senha neste link (vale por 30 minutos, uso único):\n${link}\n\nSe você não pediu isso, ignore este e-mail.`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.mail.resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromHeader(), to: [to], subject: "Redefinir sua senha do Anotô", html, text }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend responded ${res.status} ${body.slice(0, 200)}`);
  }
}
