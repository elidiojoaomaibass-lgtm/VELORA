export interface PagaJaChargeResult {
  success: boolean;
  pending: boolean;
  reference: string;
  status: string;
  checkoutUrl?: string | null;
  testMode?: boolean;
  message: string;
}

export class PagaJaClient {
  async createCharge(params: {
    method: 'mpesa' | 'emola' | 'mkesh' | 'visa_mastercard' | 'pix';
    amount: number;
    phone?: string;
    customerName: string;
    customerEmail: string;
    description?: string;
  }): Promise<PagaJaChargeResult> {
    let cleanPhone = String(params.phone || '').replace(/\D/g, '');
    if (cleanPhone.startsWith('258') && cleanPhone.length > 9) {
      cleanPhone = cleanPhone.substring(3);
    }
    cleanPhone = cleanPhone.slice(-9);

    const res = await fetch('/api/pagaja', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: Number(params.amount),
        currency: 'MZN',
        description: params.description || 'Pagamento VELORA',
        customer_name: params.customerName || 'Cliente',
        customer_email: params.customerEmail || 'cliente@velora.mz',
        customer_phone: cleanPhone || undefined,
        payment_method: params.method,
      }),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      throw new Error(data?.error || data?.message || 'Erro ao iniciar cobrança na PagaJa.');
    }

    const charge = data?.data || {};
    const status = String(charge.status || 'pending').toLowerCase();
    const reference = String(charge.reference || '');

    return {
      success: true,
      pending: status === 'pending',
      reference,
      status,
      checkoutUrl: charge.checkout_url || null,
      testMode: Boolean(charge.test_mode),
      message:
        status === 'pending'
          ? 'Pedido de PIN enviado para o seu telemóvel. Por favor, confirme...'
          : 'Pagamento confirmado!',
    };
  }

  async checkOrderPaid(reference: string): Promise<boolean> {
    if (!reference) return false;
    try {
      const res = await fetch(`/api/pagaja?reference=${encodeURIComponent(reference)}`);
      if (!res.ok) return false;
      const data: any = await res.json().catch(() => ({}));
      return Boolean(data?.paid);
    } catch {
      return false;
    }
  }
}
