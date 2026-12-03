import { NextResponse, type NextRequest } from 'next/server';
import { ghostLinkId } from '@/lib/adminSession';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

// Fixed sign-in link for a ghost account, shown in /admin/participantes: /fantasma/<id>.<sig>.
// Only works while the account is a ghost; rotating ADMIN_ACCESS_TOKEN changes the link.
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const id = ghostLinkId(token, process.env.ADMIN_ACCESS_TOKEN);
  const notFound = () => new NextResponse('Not found', { status: 404 });
  if (!id) return notFound();

  const service = createServiceClient();
  const { data: ghost } = await service.from('participants').select('email, is_ghost, deleted_at').eq('id', id).maybeSingle();
  if (!ghost?.is_ghost || ghost.deleted_at || !ghost.email) return notFound();

  const { data: link, error } = await service.auth.admin.generateLink({ type: 'magiclink', email: ghost.email });
  if (error) return NextResponse.redirect(new URL('/login?error=auth', request.nextUrl.origin));
  const supabase = await createClient();
  const { error: otpError } = await supabase.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' });

  const response = NextResponse.redirect(new URL(otpError ? '/login?error=auth' : '/auth/continue', request.nextUrl.origin));
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
