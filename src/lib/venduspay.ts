export interface VendusPayCreateResult {
  success: boolean;
  pending: boolean;
  partnerTransactionId: string;
  operatorTransactionId?: string;
  status: string;
  message: string;
}

export interface VendusPayStatusResult {
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  rawStatus: string;
  failureReason?: string;
  leftTime?: string;
}

function extractVendusError(data: any, fallback = 'Não foi possível processar o pagamento.'): string {
  const raw = String(
    data?.error ||
      data?.message ||
      (data?.errors ? JSON.stringify(data.errors) : '') ||
      ''
  ).trim();
  const lower = raw.toLowerCase();

  if (lower.includes('push em curso') || lower.includes('push pending') || lower.includes('ime001')) {
    return 'Já existe um pedido de PIN pendente neste número. Confirme ou cancele no telemóvel, ou aguarde ~1 minuto antes de tentar novamente.';
  }
  if (lower.includes('mínimo') || lower.includes('minimum')) {
    return raw || 'O valor mínimo para pagamento é 10 MT.';
  }
  if (lower.includes('saldo') || lower.includes('insufficient')) {
    return 'Saldo insuficiente na sua conta M-Pesa/e-Mola. Recarregue e tente novamente.';
  }
  if (lower.includes('pin')) {
    return 'PIN incorreto ou não introduzido a tempo. Tente novamente.';
  }
  if (lower.includes('cancel') || lower.includes('recusad') || lower.includes('rejected')) {
    return 'Pagamento cancelado ou recusado no telemóvel.';
  }
  if (lower.includes('expir') || lower.includes('timeout')) {
    return 'Tempo esgotado. Não confirmou o PIN no telemóvel a tempo.';
  }
  return raw || fallback;
}

export class VendusPayClient {
  async createPushPayment(
    method: 'mpesa' | 'emola',
    amount: number,
    phone: string
  ): Promise<VendusPayCreateResult> {
    let cleanPhone = String(phone).replace(/\D/g, '');
    if (cleanPhone.startsWith('258') && cleanPhone.length > 9) {
      cleanPhone = cleanPhone.substring(3);
    }
    cleanPhone = cleanPhone.slice(-9);

    const res = await fetch('/api/venduspay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create',
        method,
        amount: Number(amount),
        phone: cleanPhone,
      }),
    });

    const rawText = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = { error: rawText };
    }

    if (!res.ok) {
      throw new Error(extractVendusError(data));
    }

    const txData = data?.data || data || {};
    const partnerTransactionId = String(txData.partner_transaction_id || '').trim();
    const operatorTransactionId = txData.transaction_id ? String(txData.transaction_id) : undefined;
    const rawStatus = String(txData.status || 'PENDING').toUpperCase();

    if (rawStatus === 'FAILED' || rawStatus === 'CANCELLED' || rawStatus === 'EXPIRED' || rawStatus === 'ERROR') {
      throw new Error(extractVendusError(data, 'Pagamento recusado pela operadora.'));
    }

    const isImmediateSuccess =
      rawStatus === 'SUCCESS' || rawStatus === 'COMPLETED' || rawStatus === 'APPROVED' || rawStatus === 'PAID';

    return {
      success: true,
      pending: !isImmediateSuccess,
      partnerTransactionId,
      operatorTransactionId,
      status: rawStatus,
      message: 'Pedido de PIN enviado para o seu telemóvel. Por favor, confirme...',
    };
  }

  async checkStatus(partnerTransactionId: string): Promise<VendusPayStatusResult> {
    const res = await fetch(
      `/api/venduspay?partner_transaction_id=${encodeURIComponent(partnerTransactionId)}&payment_type=push`
    );
    if (!res.ok) {
      return { status: 'PENDING', rawStatus: 'UNKNOWN' };
    }
    const data = await res.json().catch(() => ({}));
    const txData = data?.data || data || {};
    const rawStatus = String(txData.status || 'PENDING').toUpperCase();

    if (
      rawStatus === 'SUCCESS' ||
      rawStatus === 'COMPLETED' ||
      rawStatus === 'APPROVED' ||
      rawStatus === 'PAID'
    ) {
      return { status: 'SUCCESS', rawStatus };
    }

    if (
      rawStatus === 'FAILED' ||
      rawStatus === 'CANCELLED' ||
      rawStatus === 'CANCELED' ||
      rawStatus === 'EXPIRED' ||
      rawStatus === 'REJECTED' ||
      rawStatus === 'ERROR'
    ) {
      return {
        status: 'FAILED',
        rawStatus,
        failureReason: extractVendusError(
          txData,
          rawStatus === 'EXPIRED'
            ? 'Tempo esgotado. Não introduziu o PIN no seu telemóvel a tempo. Tente novamente.'
            : 'Pagamento não concluído (PIN incorreto, saldo insuficiente ou cancelado). Tente novamente.'
        ),
      };
    }

    return {
      status: 'PENDING',
      rawStatus,
      leftTime: txData.left_time ? String(txData.left_time) : undefined,
    };
  }
}
