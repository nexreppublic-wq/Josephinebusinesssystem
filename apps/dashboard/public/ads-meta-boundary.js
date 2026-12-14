// Ads Center "Meta execution boundary": the real READ / WRITE / LAUNCH state.
// READ is the connection status from /api/meta/connection.
// WRITE is available only when the student's controlled write is configured on
// the server (/api/ads-center) AND Meta is connected; it only creates PAUSED objects.
// LAUNCH is never open from the dashboard.
export const META_BOUNDARY_READ_STATES=Object.freeze(['CONNECTED','CONNECTING','NOT_CONNECTED','NEEDS_RECONNECT','PERMISSION_LIMITED','ERROR']);

export function metaExecutionBoundary(connection,server){
  const status=connection&&typeof connection==='object'?connection.status:undefined;
  const read=META_BOUNDARY_READ_STATES.includes(status)?status:'UNAVAILABLE';
  const configured=Boolean(server&&typeof server==='object'&&server.controlledWrite==='CONFIGURED');
  return {read,write:configured&&read==='CONNECTED'?'CONTROLLED_WRITE_PAUSED_ONLY':'NOT_CONFIGURED',launch:'NOT_OPEN'};
}

// Reads the same projection as Settings. Any failure means READ is shown as unavailable;
// it never clears the dashboard session or cache.
export async function readMetaConnection(fetchImpl=fetch){
  try{
    const headers={'content-type':'application/json'};
    const session=await fetchImpl('/api/meta/session',{headers});
    if(!session.ok)return null;
    const response=await fetchImpl('/api/meta/connection',{headers});
    if(!response.ok)return null;
    const body=await response.json();
    return body&&typeof body==='object'&&!Array.isArray(body)?body:null;
  }catch{return null;}
}
