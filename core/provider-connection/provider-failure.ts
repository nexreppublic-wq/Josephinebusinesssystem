/** Only structured provider identities are classified. Never inspect customer
 * text, a balance screenshot, an invoice, or an arbitrary error message. */
export function classifyProviderHttp(status:number,code:string|null=null,type:string|null=null){
  const ids=[code,type];
  if(ids.includes('invalid_api_key'))return 'INVALID_API_KEY';
  if(ids.includes('model_not_found'))return 'MODEL_UNAVAILABLE';
  if(ids.some(v=>v!==null&&['billing_not_active','billing_hard_limit_reached','credit_balance_exhausted','organization_spend_limit_exceeded','organization_usage_limit_exceeded'].includes(v)))return 'BILLING_REQUIRED';
  if(ids.includes('insufficient_quota'))return 'INSUFFICIENT_QUOTA';
  if(status===401)return 'INVALID_API_KEY';
  if(status===403)return 'AUTHENTICATION_ERROR';
  if(status===408)return 'TIMEOUT';
  if(status===429)return ids.some(v=>v!==null&&['rate_limit_exceeded','rate_limit_error','slow_down'].includes(v))?'RATE_LIMITED':'UNKNOWN_PROVIDER_ERROR';
  if(status>=500)return 'PROVIDER_ERROR';
  return 'INVALID_REQUEST';
}
