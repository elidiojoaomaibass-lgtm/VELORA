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
      const errMsg = String(data?.error || data?.message || '');
      const lowerErr = errMsg.toLowerCase();
      // If PagaJa or our server timed out after sending the PIN prompt, switch to polling by phone+amount
      if (
        res.status === 504 ||
        lowerErr.includes('timeout') ||
        lowerErr.includes('etimedout') ||
        lowerErr.includes('demorou a responder') ||
        lowerErr.includes('verifica o telemóvel') ||
        lowerErr.includes('verifique o telemóvel')
      ) {
        return {
          success: true,
          pending: true,
          reference: '',
          status: 'pending',
          message: 'Pedido enviado. A aguardar confirmação no telemóvel...',
        };
      }
      throw new Error(errMsg || 'Erro ao iniciar cobrança na PagaJa.');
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

  async checkOrderPaid(
    reference: string,
    fallback?: { phone?: string; amount?: number; since?: string }
  ): Promise<boolean> {
    if (!reference && !fallback?.phone) return false;
    try {
      const params = new URLSearchParams();
      if (reference) params.set('reference', reference);
      if (fallback?.phone) params.set('phone', fallback.phone);
      if (fallback?.amount) params.set('amount', String(fallback.amount));
      if (fallback?.since) params.set('since', fallback.since);
      const res = await fetch(`/api/pagaja?${params.toString()}`);
      if (!res.ok) return false;
      const data: any = await res.json().catch(() => ({}));
      return Boolean(data?.paid);
    } catch {
      return false;
    }
  }
}
