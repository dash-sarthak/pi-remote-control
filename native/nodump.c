/*
 * pi-serve's seal: prctl(PR_SET_DUMPABLE, 0) makes the process
 * non-dumpable, so other processes of the same Termux user (the agent's
 * bash included) cannot read its /proc/<pid>/{mem,environ,maps} or attach
 * to it. Node has no prctl, hence this N-API addon; src/nodump.mjs loads it.
 */
#include <node_api.h>
#include <sys/prctl.h>

/* seal() -> true once the process is non-dumpable; throws if the kernel refuses. */
static napi_value seal(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value sealed;
  if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0) {
    napi_throw_error(env, NULL, "prctl(PR_SET_DUMPABLE, 0) failed");
    return NULL;
  }
  napi_get_boolean(env, prctl(PR_GET_DUMPABLE, 0, 0, 0, 0) == 0, &sealed);
  return sealed;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "seal", NAPI_AUTO_LENGTH, seal, NULL, &fn);
  napi_set_named_property(env, exports, "seal", fn);
  return exports;
}

NAPI_MODULE(nodump, init)
