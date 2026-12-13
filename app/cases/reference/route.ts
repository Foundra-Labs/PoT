// Retired preset endpoint. Never substitute an archived example for a live scan.
export async function GET() {
  return Response.json({ error: 'Preset cases have been removed. Run a scan to create your own case.' }, {
    status: 410, headers: { 'Cache-Control': 'no-store' },
  });
}
