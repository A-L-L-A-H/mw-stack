import { handleSignIn } from "@logto/next/server-actions";
import { NextRequest } from "next/server";
import { redirect } from "next/navigation";
import { logtoConfig } from "../logto";

export async function GET(request: NextRequest) {
  await handleSignIn(logtoConfig, request.nextUrl.searchParams);
  redirect("/");
}
