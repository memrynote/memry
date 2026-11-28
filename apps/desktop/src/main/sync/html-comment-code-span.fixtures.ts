/**
 * Notes seeded by the build before a comment inside a code span stayed the
 * span's bytes (origin/main at 6c4905d8a7), each captured as the Y.Doc update
 * that build wrote: the document it parsed from `source`, with the comment as
 * an `htmlComment` node among the span's runs. They are the real artifact, so
 * a reading rule changed since cannot be tested against a document that same
 * rule made.
 *
 * Regenerate with a checkout of that commit: seed `source` through
 * `markdownToYFragment`, then `Y.encodeStateAsUpdate(doc)` as base64.
 */
export interface OldCommentSpanNote {
  name: string
  source: string
  /** `Y.encodeStateAsUpdate` of the document, base64. */
  update: string
}

export const OLD_COMMENT_SPAN_NOTES: OldCommentSpanNote[] = [
  {
    name: 'comment crossing lines in a span',
    source: 'Run `%% c\nd %%` now.\n\nStable middle line.',
    update:
      'ARaMyeCfDwAHAQtwcm9zZW1pcnJvcgMKYmxvY2tHcm91cAcAjMngnw8AAw5ibG9ja0NvbnRhaW5lcgcAjMngnw8BAwlwYXJhZ3JhcGgHAIzJ4J8PAgYEAIzJ4J8PAwRSdW4gh4zJ4J8PAwMLaHRtbENvbW1lbnQoAIzJ4J8PCAZzb3VyY2UBdwklJSBjCmQgJSWHjMngnw8IBgQAjMngnw8KBSBub3cuKACMyeCfDwIPYmFja2dyb3VuZENvbG9yAXcHZGVmYXVsdCgAjMngnw8CCXRleHRDb2xvcgF3B2RlZmF1bHQoAIzJ4J8PAg10ZXh0QWxpZ25tZW50AXcEbGVmdCgAjMngnw8BAmlkAXckZDg5NzJmNmMtZWYzMy00YmRlLWJmM2QtMjI5ZmEyOWY0NGUzh4zJ4J8PAQMOYmxvY2tDb250YWluZXIHAIzJ4J8PFAMJcGFyYWdyYXBoBwCMyeCfDxUGBACMyeCfDxYTU3RhYmxlIG1pZGRsZSBsaW5lLigAjMngnw8VD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAIzJ4J8PFQl0ZXh0Q29sb3IBdwdkZWZhdWx0KACMyeCfDxUNdGV4dEFsaWdubWVudAF3BGxlZnQoAIzJ4J8PFAJpZAF3JDA1ZTU5ZWQzLTA5MmQtNDdkYS1hZWI0LTNjNTZhNDI2YWJhMSgBDm1hcmtkb3duU291cmNlBnJlY29yZAF2AwZzb3VyY2V3KVJ1biBgJSUgYwpkICUlYCBub3cuCgpTdGFibGUgbWlkZGxlIGxpbmUuDGh0bWxDb21tZW50c3gObG9zc2xlc3NCbG9ja3N4AA=='
  },
  {
    name: 'comment alone on a line inside a span',
    source: '`a\n%% c %%\nb`\n\nStable middle line.',
    update:
      'ARqnv/7UDAAHAQtwcm9zZW1pcnJvcgMKYmxvY2tHcm91cAcAp7/+1AwAAw5ibG9ja0NvbnRhaW5lcgcAp7/+1AwBAwlwYXJhZ3JhcGgHAKe//tQMAgYGAKe//tQMAwRjb2RlAnt9hKe//tQMBAJhIIanv/7UDAYEY29kZQRudWxsh6e//tQMAwMLaHRtbENvbW1lbnQoAKe//tQMCAZzb3VyY2UBdwclJSBjICUlh6e//tQMCAYGAKe//tQMCgRjb2RlAnt9hKe//tQMCwIgYoanv/7UDA0EY29kZQRudWxsKACnv/7UDAIPYmFja2dyb3VuZENvbG9yAXcHZGVmYXVsdCgAp7/+1AwCCXRleHRDb2xvcgF3B2RlZmF1bHQoAKe//tQMAg10ZXh0QWxpZ25tZW50AXcEbGVmdCgAp7/+1AwBAmlkAXckMzMzYjNiNjAtNjIyOC00NTZlLWEwYWYtZjdlZWU3NWE0YjY5h6e//tQMAQMOYmxvY2tDb250YWluZXIHAKe//tQMEwMJcGFyYWdyYXBoBwCnv/7UDBQGBACnv/7UDBUTU3RhYmxlIG1pZGRsZSBsaW5lLigAp7/+1AwUD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAKe//tQMFAl0ZXh0Q29sb3IBdwdkZWZhdWx0KACnv/7UDBQNdGV4dEFsaWdubWVudAF3BGxlZnQoAKe//tQMEwJpZAF3JGU1Yjg3OWQxLWM5NTYtNDRlYy1iYjkzLWVkMTY4OTczYTJmMygBDm1hcmtkb3duU291cmNlBnJlY29yZAF2AwZzb3VyY2V3ImBhCiUlIGMgJSUKYmAKClN0YWJsZSBtaWRkbGUgbGluZS4MaHRtbENvbW1lbnRzeA5sb3NzbGVzc0Jsb2Nrc3gA'
  },
  {
    name: 'comment between the spans of a paragraph',
    source: '`a %% b\nc %% d` tail\n\nStable middle line.',
    update:
      'ARuZ9c3/BgAHAQtwcm9zZW1pcnJvcgMKYmxvY2tHcm91cAcAmfXN/wYAAw5ibG9ja0NvbnRhaW5lcgcAmfXN/wYBAwlwYXJhZ3JhcGgHAJn1zf8GAgYGAJn1zf8GAwRjb2RlAnt9hJn1zf8GBAJhIIaZ9c3/BgYEY29kZQRudWxsh5n1zf8GAwMLaHRtbENvbW1lbnQoAJn1zf8GCAZzb3VyY2UBdwklJSBiCmMgJSWHmfXN/wYIBgYAmfXN/wYKBGNvZGUCe32EmfXN/wYLAiBkhpn1zf8GDQRjb2RlBG51bGyEmfXN/wYOBSB0YWlsKACZ9c3/BgIPYmFja2dyb3VuZENvbG9yAXcHZGVmYXVsdCgAmfXN/wYCCXRleHRDb2xvcgF3B2RlZmF1bHQoAJn1zf8GAg10ZXh0QWxpZ25tZW50AXcEbGVmdCgAmfXN/wYBAmlkAXckYTY4ZmI4MjgtNzAwZC00NDJkLWIwYTQtZDg4NzY3MjFhNGI5h5n1zf8GAQMOYmxvY2tDb250YWluZXIHAJn1zf8GGAMJcGFyYWdyYXBoBwCZ9c3/BhkGBACZ9c3/BhoTU3RhYmxlIG1pZGRsZSBsaW5lLigAmfXN/wYZD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAJn1zf8GGQl0ZXh0Q29sb3IBdwdkZWZhdWx0KACZ9c3/BhkNdGV4dEFsaWdubWVudAF3BGxlZnQoAJn1zf8GGAJpZAF3JDI0Zjc5ZjllLWQzOWMtNDAyNi05NzkwLWRjMzYyMjExZDAwZigBDm1hcmtkb3duU291cmNlBnJlY29yZAF2AwZzb3VyY2V3KWBhICUlIGIKYyAlJSBkYCB0YWlsCgpTdGFibGUgbWlkZGxlIGxpbmUuDGh0bWxDb21tZW50c3gObG9zc2xlc3NCbG9ja3N4AA=='
  }
]
