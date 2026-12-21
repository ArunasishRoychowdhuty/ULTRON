#define NAPI_VERSION 8
#include <node_api.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern double ultron_cosine_f32(const float *a, const float *b, int32_t dims);
extern void ultron_embed_128(const uint8_t *utf8, int32_t len, float *out_128);
extern int32_t ultron_batch_cosine_top_k(const float *q, const float *mat, int32_t count, int32_t dims, float min_score, int32_t *out_idx, float *out_scores, int32_t max_out);
extern int32_t ultron_sparse_trigram_top_k(const uint8_t *q_utf8, int32_t q_len, const uint8_t *docs_packed, int32_t docs_packed_len, float min_score, int32_t *out_idx, float *out_scores, int32_t max_out);
extern int32_t ultron_scan_proc_rss(int32_t limit, int32_t *out_pids, double *out_rss_mb, char *out_names_flat);
extern int32_t ultron_scan_proc_debug_ports(int32_t *out_ports, int32_t max_ports);
extern int32_t ultron_parse_os_event(int32_t kind_code, const uint8_t *raw_utf8, int32_t raw_len, uint8_t *out_buf, int32_t buf_cap);
extern int32_t ultron_unified_diff(const uint8_t *orig_utf8, int32_t orig_len, int32_t is_new_file, const uint8_t *prop_utf8, int32_t prop_len, const uint8_t *path_utf8, int32_t path_len, int32_t context_lines, uint8_t *out_buf, int32_t out_cap, int32_t *out_added, int32_t *out_removed);
extern int64_t ultron_verify_audit_batch(const uint8_t *blob, int32_t blob_len, const uint8_t *expected_prev_utf8, int32_t expected_prev_len, uint8_t *out_head_buf, int32_t out_head_cap, int32_t *out_head_len, int32_t *out_reason_code);
extern int32_t ultron_scan_desktop_apps(const uint8_t *dirs_nl, int32_t dirs_len, uint8_t *out_buf, int32_t out_cap);
extern int32_t ultron_list_user_dir(const uint8_t *dir_utf8, int32_t dir_len, const uint8_t *filter_utf8, int32_t filter_len, int32_t max_items, uint8_t *out_buf, int32_t out_cap);
extern int32_t ultron_walk_code_files(const uint8_t *app_root_utf8, int32_t root_len, const uint8_t *dirs_nl, int32_t dirs_len, int32_t max_files, int32_t max_bytes, uint8_t *out_buf, int32_t out_cap);

static char *dup_napi_str(napi_env env, napi_value val, size_t *out_len) {
  napi_valuetype t = napi_undefined;
  size_t len = 0;
  if (val && napi_typeof(env, val, &t) == napi_ok && t == napi_string) {
    napi_get_value_string_utf8(env, val, NULL, 0, &len);
  }
  char *buf = (char *)malloc(len + 1);
  if (!buf) { *out_len = 0; return NULL; }
  buf[0] = '\0';
  if (len > 0) napi_get_value_string_utf8(env, val, buf, len + 1, &len);
  *out_len = len;
  return buf;
}

typedef struct { uint8_t *data; size_t len; size_t cap; } ByteVec;

static int bv_ensure(ByteVec *bv, size_t extra) {
  if (bv->len + extra <= bv->cap) return 1;
  size_t next = bv->cap ? bv->cap : 4096;
  while (next < bv->len + extra) next *= 2;
  uint8_t *p = (uint8_t *)realloc(bv->data, next);
  if (!p) return 0;
  bv->data = p;
  bv->cap = next;
  return 1;
}

static int bv_push_u32(ByteVec *bv, uint32_t v) {
  if (!bv_ensure(bv, 4)) return 0;
  bv->data[bv->len++] = (uint8_t)(v & 0xff);
  bv->data[bv->len++] = (uint8_t)((v >> 8) & 0xff);
  bv->data[bv->len++] = (uint8_t)((v >> 16) & 0xff);
  bv->data[bv->len++] = (uint8_t)((v >> 24) & 0xff);
  return 1;
}

static int bv_push_str(ByteVec *bv, napi_env env, napi_value val) {
  size_t len = 0;
  char *s = dup_napi_str(env, val, &len);
  if (!s) return 0;
  int ok = bv_push_u32(bv, (uint32_t)len) && bv_ensure(bv, len);
  if (ok && len > 0) {
    memcpy(bv->data + bv->len, s, len);
    bv->len += len;
  }
  free(s);
  return ok;
}

static napi_value build_idx_score_array(napi_env env, const int32_t *idx, const float *scores, int32_t n) {
  napi_value arr;
  napi_create_array_with_length(env, (size_t)(n > 0 ? n : 0), &arr);
  for (int32_t i = 0; i < n; i++) {
    napi_value obj, vi, vs;
    napi_create_object(env, &obj);
    napi_create_int32(env, idx[i], &vi);
    napi_create_double(env, round((double)scores[i] * 10000.0) / 10000.0, &vs);
    napi_set_named_property(env, obj, "index", vi);
    napi_set_named_property(env, obj, "score", vs);
    napi_set_element(env, arr, (uint32_t)i, obj);
  }
  return arr;
}

static napi_value js_cosine(napi_env env, napi_callback_info info) {
  size_t argc = 2, la = 0, lb = 0;
  napi_value args[2], res;
  napi_typedarray_type ta, tb;
  void *pa = NULL, *pb = NULL;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  double val = (argc >= 2 &&
      napi_get_typedarray_info(env, args[0], &ta, &la, &pa, NULL, NULL) == napi_ok &&
      napi_get_typedarray_info(env, args[1], &tb, &lb, &pb, NULL, NULL) == napi_ok &&
      ta == napi_float32_array && tb == napi_float32_array && la == lb)
    ? ultron_cosine_f32((const float *)pa, (const float *)pb, (int32_t)la)
    : 0.0;
  napi_create_double(env, val, &res);
  return res;
}

static napi_value js_embed128(napi_env env, napi_callback_info info) {
  size_t argc = 1, slen = 0;
  napi_value args[1], ab, out;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  char *text = dup_napi_str(env, argc >= 1 ? args[0] : NULL, &slen);
  if (slen > 8192) slen = 8192;
  void *buf = NULL;
  napi_create_arraybuffer(env, 128 * sizeof(float), &buf, &ab);
  ultron_embed_128((const uint8_t *)(text ? text : ""), (int32_t)slen, (float *)buf);
  free(text);
  napi_create_typedarray(env, napi_float32_array, 128, ab, 0, &out);
  return out;
}

static napi_value js_batch_top_k(napi_env env, napi_callback_info info) {
  size_t argc = 5, lq = 0, lm = 0;
  napi_value args[5], empty;
  napi_typedarray_type tq, tm;
  void *pq = NULL, *pm = NULL;
  int32_t dims = 128, max_out = 10;
  double min_score = 0.0;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 2 ||
      napi_get_typedarray_info(env, args[0], &tq, &lq, &pq, NULL, NULL) != napi_ok ||
      napi_get_typedarray_info(env, args[1], &tm, &lm, &pm, NULL, NULL) != napi_ok ||
      tq != napi_float32_array || tm != napi_float32_array || lq == 0 || lm < lq) {
    napi_create_array_with_length(env, 0, &empty);
    return empty;
  }
  if (argc >= 3) napi_get_value_int32(env, args[2], &dims);
  if (argc >= 4) napi_get_value_double(env, args[3], &min_score);
  if (argc >= 5) napi_get_value_int32(env, args[4], &max_out);
  if (dims <= 0) dims = (int32_t)lq;
  int32_t count = (int32_t)(lm / (size_t)dims);
  if (max_out < 1) max_out = 1;
  if (max_out > count) max_out = count;

  int32_t *idx = (int32_t *)malloc((size_t)max_out * sizeof(int32_t));
  float *scores = (float *)malloc((size_t)max_out * sizeof(float));
  int32_t n = ultron_batch_cosine_top_k((const float *)pq, (const float *)pm, count, dims, (float)min_score, idx, scores, max_out);
  napi_value arr = build_idx_score_array(env, idx, scores, n);
  free(idx);
  free(scores);
  return arr;
}

static napi_value js_sparse_trigram_top_k(napi_env env, napi_callback_info info) {
  size_t argc = 4, q_len = 0;
  uint32_t doc_count = 0;
  napi_value args[4], empty;
  double min_score = 0.1;
  int32_t max_out = 50;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  bool is_arr = false;
  if (argc < 2 || napi_is_array(env, args[1], &is_arr) != napi_ok || !is_arr) {
    napi_create_array_with_length(env, 0, &empty);
    return empty;
  }
  napi_get_array_length(env, args[1], &doc_count);
  if (doc_count == 0) { napi_create_array_with_length(env, 0, &empty); return empty; }
  if (argc >= 3) napi_get_value_double(env, args[2], &min_score);
  if (argc >= 4) napi_get_value_int32(env, args[3], &max_out);
  if (max_out < 1) max_out = 1;
  if ((uint32_t)max_out > doc_count) max_out = (int32_t)doc_count;

  char *query = dup_napi_str(env, args[0], &q_len);
  ByteVec bv = { NULL, 0, 0 };
  for (uint32_t i = 0; i < doc_count; i++) {
    napi_value el;
    napi_get_element(env, args[1], i, &el);
    bv_push_str(&bv, env, el);
  }
  int32_t *idx = (int32_t *)malloc((size_t)max_out * sizeof(int32_t));
  float *scores = (float *)malloc((size_t)max_out * sizeof(float));
  int32_t n = ultron_sparse_trigram_top_k((const uint8_t *)(query ? query : ""), (int32_t)q_len, bv.data, (int32_t)bv.len, (float)min_score, idx, scores, max_out);
  napi_value arr = build_idx_score_array(env, idx, scores, n);
  free(idx); free(scores); free(bv.data); free(query);
  return arr;
}

static napi_value js_scan_proc(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1], arr;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  int32_t limit = 15;
  if (argc >= 1) napi_get_value_int32(env, args[0], &limit);
  if (limit < 1) limit = 1;
  if (limit > 100) limit = 100;

  int32_t *pids = (int32_t *)malloc((size_t)limit * sizeof(int32_t));
  double *rss = (double *)malloc((size_t)limit * sizeof(double));
  char *names = (char *)calloc((size_t)limit, 64);
  int32_t count = ultron_scan_proc_rss(limit, pids, rss, names);

  napi_create_array_with_length(env, (size_t)count, &arr);
  for (int32_t i = 0; i < count; i++) {
    napi_value obj, vpid, vram, vname;
    napi_create_object(env, &obj);
    napi_create_int32(env, pids[i], &vpid);
    napi_create_double(env, round(rss[i] * 100.0) / 100.0, &vram);
    napi_create_string_utf8(env, names + (i * 64), NAPI_AUTO_LENGTH, &vname);
    napi_set_named_property(env, obj, "pid", vpid);
    napi_set_named_property(env, obj, "ramMB", vram);
    napi_set_named_property(env, obj, "name", vname);
    napi_set_element(env, arr, (uint32_t)i, obj);
  }
  free(pids); free(rss); free(names);
  return arr;
}

static napi_value js_scan_proc_debug_ports(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1], arr;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  int32_t max_ports = 64;
  if (argc >= 1) napi_get_value_int32(env, args[0], &max_ports);
  if (max_ports < 1) max_ports = 1;
  if (max_ports > 256) max_ports = 256;
  int32_t *ports = (int32_t *)malloc((size_t)max_ports * sizeof(int32_t));
  int32_t n = ultron_scan_proc_debug_ports(ports, max_ports);
  napi_create_array_with_length(env, (size_t)(n > 0 ? n : 0), &arr);
  for (int32_t i = 0; i < n; i++) {
    napi_value vp;
    napi_create_int32(env, ports[i], &vp);
    napi_set_element(env, arr, (uint32_t)i, vp);
  }
  free(ports);
  return arr;
}

static napi_value js_parse_os_event(napi_env env, napi_callback_info info) {
  size_t argc = 2, slen = 0;
  napi_value args[2], out;
  int32_t kind = 0;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 2) { napi_get_null(env, &out); return out; }
  napi_get_value_int32(env, args[0], &kind);
  char *raw = dup_napi_str(env, args[1], &slen);
  if (!raw || slen == 0 || slen > 65536) { free(raw); napi_get_null(env, &out); return out; }
  char *jbuf = (char *)malloc(2048);
  int32_t n = ultron_parse_os_event(kind, (const uint8_t *)raw, (int32_t)slen, (uint8_t *)jbuf, 2048);
  free(raw);
  if (n <= 0) { free(jbuf); napi_get_null(env, &out); return out; }
  napi_create_string_utf8(env, jbuf, (size_t)n, &out);
  free(jbuf);
  return out;
}

static napi_value js_unified_diff(napi_env env, napi_callback_info info) {
  size_t argc = 5, lo = 0, lp = 0, lf = 0;
  napi_value args[5], obj, v_uni, v_add, v_rem, v_unc;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  bool is_new = false;
  if (argc >= 5) napi_get_value_bool(env, args[4], &is_new);
  int32_t ctx = 3;
  if (argc >= 4) napi_get_value_int32(env, args[3], &ctx);
  char *orig = is_new ? NULL : dup_napi_str(env, argc >= 1 ? args[0] : NULL, &lo);
  char *prop = dup_napi_str(env, argc >= 2 ? args[1] : NULL, &lp);
  char *fpath = dup_napi_str(env, argc >= 3 ? args[2] : NULL, &lf);

  int32_t cap = 65536, added = 0, removed = 0;
  uint8_t *out = (uint8_t *)malloc((size_t)cap);
  int32_t rc = ultron_unified_diff((const uint8_t *)orig, (int32_t)lo, is_new ? 1 : 0, (const uint8_t *)prop, (int32_t)lp, (const uint8_t *)(lf ? fpath : "file"), (int32_t)(lf ? lf : 4), ctx, out, cap, &added, &removed);
  if (rc < 0 && -rc < 16 * 1024 * 1024) {
    cap = -rc + 16;
    uint8_t *bigger = (uint8_t *)realloc(out, (size_t)cap);
    if (bigger) {
      out = bigger;
      rc = ultron_unified_diff((const uint8_t *)orig, (int32_t)lo, is_new ? 1 : 0, (const uint8_t *)prop, (int32_t)lp, (const uint8_t *)(lf ? fpath : "file"), (int32_t)(lf ? lf : 4), ctx, out, cap, &added, &removed);
    }
  }
  free(orig); free(prop); free(fpath);
  napi_create_object(env, &obj);
  if (rc == 0) {
    napi_create_string_utf8(env, "(No textual changes)", NAPI_AUTO_LENGTH, &v_uni);
  } else if (rc > 0) {
    napi_create_string_utf8(env, (const char *)out, (size_t)rc, &v_uni);
  } else {
    napi_create_string_utf8(env, "", 0, &v_uni);
  }
  free(out);
  napi_create_int32(env, added, &v_add);
  napi_create_int32(env, removed, &v_rem);
  napi_get_boolean(env, rc == 0, &v_unc);
  napi_set_named_property(env, obj, "unified", v_uni);
  napi_set_named_property(env, obj, "added", v_add);
  napi_set_named_property(env, obj, "removed", v_rem);
  napi_set_named_property(env, obj, "unchanged", v_unc);
  return obj;
}

static napi_value js_verify_audit_batch(napi_env env, napi_callback_info info) {
  size_t argc = 2, exp_len = 0;
  uint32_t n = 0;
  napi_value args[2], obj;
  bool is_arr = false;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  napi_create_object(env, &obj);
  if (argc < 2 || napi_is_array(env, args[0], &is_arr) != napi_ok || !is_arr) {
    napi_value vf; napi_get_boolean(env, false, &vf); napi_set_named_property(env, obj, "valid", vf); return obj;
  }
  napi_get_array_length(env, args[0], &n);
  char *exp_prev = dup_napi_str(env, args[1], &exp_len);
  ByteVec bv = { NULL, 0, 0 };
  for (uint32_t i = 0; i < n; i++) {
    napi_value row, vseq, vprev, ventry, vpay;
    int32_t seq = 0;
    napi_get_element(env, args[0], i, &row);
    napi_get_named_property(env, row, "seq", &vseq);
    napi_get_value_int32(env, vseq, &seq);
    napi_get_named_property(env, row, "prev_hash", &vprev);
    napi_get_named_property(env, row, "entry_hash", &ventry);
    napi_get_named_property(env, row, "payload", &vpay);
    bv_push_u32(&bv, (uint32_t)seq);
    bv_push_str(&bv, env, vprev);
    bv_push_str(&bv, env, ventry);
    bv_push_str(&bv, env, vpay);
  }
  char head_buf[128] = {0};
  int32_t head_len = 0, reason_code = 0;
  int64_t rc = ultron_verify_audit_batch(bv.data, (int32_t)bv.len, (const uint8_t *)exp_prev, (int32_t)exp_len, (uint8_t *)head_buf, 128, &head_len, &reason_code);
  free(bv.data); free(exp_prev);
  if (rc < 0) {
    napi_value vf, vs, vr;
    napi_get_boolean(env, false, &vf);
    napi_create_int64(env, -rc, &vs);
    napi_create_int32(env, reason_code, &vr);
    napi_set_named_property(env, obj, "valid", vf);
    napi_set_named_property(env, obj, "brokenAtSeq", vs);
    napi_set_named_property(env, obj, "reasonCode", vr);
    return obj;
  }
  napi_value vt, vc, vh;
  napi_get_boolean(env, true, &vt);
  napi_create_int64(env, rc, &vc);
  napi_create_string_utf8(env, head_buf, (size_t)head_len, &vh);
  napi_set_named_property(env, obj, "valid", vt);
  napi_set_named_property(env, obj, "verified", vc);
  napi_set_named_property(env, obj, "headHash", vh);
  return obj;
}

static napi_value js_scan_desktop_apps(napi_env env, napi_callback_info info) {
  size_t argc = 1, dlen = 0;
  napi_value args[1], out_str;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  char *dirs = dup_napi_str(env, argc >= 1 ? args[0] : NULL, &dlen);
  int32_t cap = 131072;
  uint8_t *buf = (uint8_t *)malloc((size_t)cap);
  int32_t rc = ultron_scan_desktop_apps((const uint8_t *)dirs, (int32_t)dlen, buf, cap);
  if (rc < 0 && -rc < 4 * 1024 * 1024) {
    cap = -rc + 16;
    uint8_t *b2 = (uint8_t *)realloc(buf, (size_t)cap);
    if (b2) { buf = b2; rc = ultron_scan_desktop_apps((const uint8_t *)dirs, (int32_t)dlen, buf, cap); }
  }
  free(dirs);
  napi_create_string_utf8(env, rc >= 0 ? (const char *)buf : "[]", rc >= 0 ? (size_t)rc : 2, &out_str);
  free(buf);
  return out_str;
}

static napi_value js_list_user_dir(napi_env env, napi_callback_info info) {
  size_t argc = 3, dlen = 0, flen = 0;
  napi_value args[3], out_str;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  char *dir = dup_napi_str(env, argc >= 1 ? args[0] : NULL, &dlen);
  char *flt = dup_napi_str(env, argc >= 2 ? args[1] : NULL, &flen);
  int32_t max_items = 80;
  if (argc >= 3) napi_get_value_int32(env, args[2], &max_items);
  int32_t cap = 65536;
  uint8_t *buf = (uint8_t *)malloc((size_t)cap);
  int32_t rc = ultron_list_user_dir((const uint8_t *)dir, (int32_t)dlen, (const uint8_t *)flt, (int32_t)flen, max_items, buf, cap);
  if (rc < 0 && -rc < 2 * 1024 * 1024) {
    cap = -rc + 16;
    uint8_t *b2 = (uint8_t *)realloc(buf, (size_t)cap);
    if (b2) { buf = b2; rc = ultron_list_user_dir((const uint8_t *)dir, (int32_t)dlen, (const uint8_t *)flt, (int32_t)flen, max_items, buf, cap); }
  }
  free(dir); free(flt);
  napi_create_string_utf8(env, rc >= 0 ? (const char *)buf : "[]", rc >= 0 ? (size_t)rc : 2, &out_str);
  free(buf);
  return out_str;
}

static napi_value js_walk_code_files(napi_env env, napi_callback_info info) {
  size_t argc = 4, rlen = 0, dlen = 0;
  napi_value args[4], out_str;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  char *root = dup_napi_str(env, argc >= 1 ? args[0] : NULL, &rlen);
  char *dirs = dup_napi_str(env, argc >= 2 ? args[1] : NULL, &dlen);
  int32_t max_files = 2500, max_bytes = 1500000;
  if (argc >= 3) napi_get_value_int32(env, args[2], &max_files);
  if (argc >= 4) napi_get_value_int32(env, args[3], &max_bytes);
  int32_t cap = 262144;
  uint8_t *buf = (uint8_t *)malloc((size_t)cap);
  int32_t rc = ultron_walk_code_files((const uint8_t *)root, (int32_t)rlen, (const uint8_t *)dirs, (int32_t)dlen, max_files, max_bytes, buf, cap);
  if (rc < 0 && -rc < 8 * 1024 * 1024) {
    cap = -rc + 16;
    uint8_t *b2 = (uint8_t *)realloc(buf, (size_t)cap);
    if (b2) { buf = b2; rc = ultron_walk_code_files((const uint8_t *)root, (int32_t)rlen, (const uint8_t *)dirs, (int32_t)dlen, max_files, max_bytes, buf, cap); }
  }
  free(root); free(dirs);
  napi_create_string_utf8(env, rc >= 0 ? (const char *)buf : "[]", rc >= 0 ? (size_t)rc : 2, &out_str);
  free(buf);
  return out_str;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    { "cosineSimilarity", 0, js_cosine, 0, 0, 0, napi_default, 0 },
    { "embed128", 0, js_embed128, 0, 0, 0, napi_default, 0 },
    { "batchCosineTopK", 0, js_batch_top_k, 0, 0, 0, napi_default, 0 },
    { "sparseTrigramTopK", 0, js_sparse_trigram_top_k, 0, 0, 0, napi_default, 0 },
    { "scanProcRss", 0, js_scan_proc, 0, 0, 0, napi_default, 0 },
    { "scanProcDebugPorts", 0, js_scan_proc_debug_ports, 0, 0, 0, napi_default, 0 },
    { "parseOsEventJson", 0, js_parse_os_event, 0, 0, 0, napi_default, 0 },
    { "unifiedDiff", 0, js_unified_diff, 0, 0, 0, napi_default, 0 },
    { "verifyAuditBatch", 0, js_verify_audit_batch, 0, 0, 0, napi_default, 0 },
    { "scanDesktopApps", 0, js_scan_desktop_apps, 0, 0, 0, napi_default, 0 },
    { "listUserDir", 0, js_list_user_dir, 0, 0, 0, napi_default, 0 },
    { "walkCodeFiles", 0, js_walk_code_files, 0, 0, 0, napi_default, 0 }
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
