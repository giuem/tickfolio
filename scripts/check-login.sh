#!/usr/bin/env bash
# 对着一个刚建好的空实例检查登录流程。会设置密码，不要用在正式环境。
set -euo pipefail
base=$1
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT

# 用法：expect <说明> <期望的“状态码 跳转地址”> <curl 参数…>
expect() {
  local name=$1 want=$2 got
  shift 2
  got=$(curl --silent --output /dev/null --write-out '%{http_code} %{redirect_url}' "$@")
  got=${got//$base/}
  [[ "${got% }" == "$want" ]] || { echo "失败：$name。期望 $want，实际 $got" >&2; exit 1; }
  echo "通过：$name"
}
submit=(--request POST --header "origin: $base" --cookie "$jar" --cookie-jar "$jar")
mcp=(--request POST --header "content-type: application/json" --data '{}' "$base/api/mcp")

expect "设置密码前，页面跳到设置页" "303 /setup" "$base/holdings"
expect "设置密码前，登录页也不开放" "303 /setup" "$base/login"
expect "其他网站不能提交设置表单" "403" --request POST --header "origin: https://evil.example" --data "password=12345678&confirm=12345678" "$base/setup"
expect "设置密码前，passkey 登录也不开放" "401" --request POST --header "origin: $base" "$base/api/passkey/options"
expect "密码太短" "303 /setup?error=short" "${submit[@]}" --data "password=123&confirm=123" "$base/setup"
expect "设置密码后直接登录" "303 /" "${submit[@]}" --data "password=correct-horse&confirm=correct-horse" "$base/setup"
expect "登录后可以访问页面" "200" --cookie "$jar" "$base/holdings"
expect "登录后没有 key，也不能访问 MCP" "401" --cookie "$jar" "${mcp[@]}"
expect "退出登录" "303 /login" "${submit[@]}" "$base/logout"

for path in / /holdings /cash-flows /sources /no-such-page /setup; do
  expect "未登录访问 $path" "303 /login" "$base$path"
done
expect "未登录访问接口" "401" "$base/api/anything"
expect "没有 key 不能访问 MCP" "401" "${mcp[@]}"
expect "key 不对不能访问 MCP" "401" --header "authorization: Bearer tf_wrong" "${mcp[@]}"
expect "未登录调用 server function" "401" --request POST --header "origin: $base" "$base/_serverFn/anything"
expect "没有添加过 passkey 时不能用它登录" "400" --request POST --header "origin: $base" "$base/api/passkey/options"
expect "伪造的 passkey 不能登录" "400" --request POST --header "origin: $base" --header "content-type: application/json" --data '{"id":"forged"}' "$base/api/passkey/login"
expect "其他网站不能提交 passkey" "403" --request POST --header "origin: https://evil.example" --data '{}' "$base/api/passkey/login"
expect "已有密码时不能重新设置" "303 /login" "${submit[@]}" --data "password=attacker-pass&confirm=attacker-pass" "$base/setup"
expect "新密码没有生效" "303 /login?error=wrong" "${submit[@]}" --data "password=attacker-pass" "$base/login"
expect "原密码可以登录" "303 /" "${submit[@]}" --data "password=correct-horse" "$base/login"
expect "健康检查不需要登录" "200" "$base/api/health"

for _ in 1 2 3 4 5; do
  curl --silent --output /dev/null --request POST --header "origin: $base" --data "password=wrong" "$base/login"
done
expect "连续输错后，正确密码也要等待" "303 /login?wait=30" --request POST --header "origin: $base" --data "password=correct-horse" "$base/login"
