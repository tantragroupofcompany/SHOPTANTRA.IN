import { createTransporter } from './email';

export interface AlertStatus {
  emailSent: boolean;
  smsSent: boolean;
  whatsappSent: boolean;
}

async function emailAlert(email: string, subject: string, text: string): Promise<AlertStatus> {
  const status = {emailSent:false, smsSent:false, whatsappSent:false};
  // Never address a receipt to a fabricated mailbox or parse an address list.
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS ||
      !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return status;
  try {
    const {accepted} = await createTransporter().sendMail({
      from:process.env.SMTP_FROM || process.env.SMTP_USER, to:email, subject, text,
    });
    status.emailSent = accepted.length > 0;
  } catch {
    console.warn('Order notification email could not be sent.');
  }
  return status;
}

export function sendOrderConfirmationAlert(email: string, _phone: string, name: string, orderNumber: string,
    amount: number, mode: 'COD' | 'CAPTURED') {
  const payment = mode === 'COD' ? `₹${amount} is payable on delivery.` : `Your payment of ₹${amount} was received.`;
  return emailAlert(email, `Order confirmed: ${orderNumber}`, `Hello ${name}, your ShopTantra order ${orderNumber} is confirmed. ${payment}`);
}

export function sendShippingUpdateAlert(_phone: string, email: string, orderNumber: string, trackingNumber: string, carrier: string, trackingLink: string) {
  return emailAlert(email, `Order shipped: ${orderNumber}`, `Carrier: ${carrier}. Tracking number: ${trackingNumber}. ${trackingLink}`);
}

export function sendDeliveryAlert(_phone: string, email: string, orderNumber: string) {
  return emailAlert(email, `Order delivered: ${orderNumber}`, `Your ShopTantra order ${orderNumber} has been delivered.`);
}
