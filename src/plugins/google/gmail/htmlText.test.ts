import { describe, expect, it } from "vitest";
import { htmlToText } from "./htmlText.js";

describe("htmlToText", () => {
  it("turns paragraphs and line breaks into newlines", () => {
    expect(htmlToText("<p>Hello</p><p>First<br>Second<br/>Third</p>")).toBe(
      "Hello\n\nFirst\nSecond\nThird",
    );
  });

  it("starts list items with a dash", () => {
    expect(htmlToText("<ul><li>One</li><li>Two</li></ul>")).toBe("- One\n\n- Two");
  });

  it("keeps a link's text and its URL when they differ", () => {
    expect(htmlToText('See <a href="https://example.com/doc">the doc</a>.')).toBe(
      "See the doc (https://example.com/doc).",
    );
  });

  it("keeps only the URL when the link text is the URL", () => {
    expect(htmlToText('<a href="https://example.com"> https://example.com </a>')).toBe(
      "https://example.com",
    );
  });

  it("drops head, script, style and comments", () => {
    const html =
      '<html><HEAD><title>T</title></HEAD><body><script type="x">alert(1)</script>' +
      "<STYLE media='all'>p{}</STYLE><!-- hidden -->Visible</body></html>";
    expect(htmlToText(html)).toBe("Visible");
  });

  it("decodes named and numeric entities and keeps escaped tags literal", () => {
    expect(
      htmlToText(
        "Tom &amp; Jerry&nbsp;&mdash; it&#39;s &#x27;caf&eacute;&#x27; &lt;b&gt; &unknown;",
      ),
    ).toBe("Tom & Jerry — it's 'café' <b> &unknown;");
  });

  it("drops blockquotes and nested gmail_quote divs with dropQuotes", () => {
    const html =
      "<div>Reply</div><blockquote>Old <blockquote>older</blockquote> tail</blockquote>" +
      '<div class="gmail_quote extra"><div>On Mon wrote:</div><div>quoted</div></div><p>After</p>';
    expect(htmlToText(html, { dropQuotes: true })).toBe("Reply\n\nAfter");
  });

  it("keeps quoted text without dropQuotes", () => {
    const html = '<div>Reply</div><div class="gmail_quote"><div>quoted</div></div>';
    expect(htmlToText(html)).toBe("Reply\n\nquoted");
  });

  it("collapses runs of blank lines and trims trailing spaces", () => {
    expect(htmlToText("<p>A   </p><br><br><br><br><p>B</p>")).toBe("A\n\nB");
  });

  it("treats the HTML source's own line breaks and indentation as single spaces", () => {
    const html =
      "<div>\n  <p>\n    Hello\n    world\n  </p>\n  <ul>\n    <li>One</li>\n  </ul>\n</div>";
    expect(htmlToText(html)).toBe("Hello world\n\n- One");
  });

  it("drops everything after an unterminated comment", () => {
    expect(htmlToText("Before<!-- never closed <p>After</p>")).toBe("Before");
  });

  it("keeps the text after a closed script", () => {
    expect(htmlToText("<script>var a = '<p>';</script>After")).toBe("After");
  });

  it("keeps the text of a link without href", () => {
    expect(htmlToText('See <a name="x">the anchor</a>.')).toBe("See the anchor.");
  });
});

describe("hostile input", () => {
  it("keeps the line structure after an anchor that is never closed", () => {
    expect(htmlToText('<a href="https://example.com">link<p>after</p><p>more</p>')).toBe(
      "link\nafter\n\nmore",
    );
  });

  it("keeps many unterminated anchors as literal text", () => {
    const html = "<a ".repeat(400_000);
    expect(htmlToText(html)).toBe(html.trim());
  });

  it("drops many unterminated comments", () => {
    expect(htmlToText("<!--x".repeat(250_000))).toBe("");
  });

  it("drops many unclosed scripts", () => {
    expect(htmlToText("<script>".repeat(150_000))).toBe("");
  });

  it("keeps a long run of bare < as literal text", () => {
    const html = "<".repeat(1_000_000);
    expect(htmlToText(html)).toBe(html);
  });

  it("renders many closed links", () => {
    const text = htmlToText('<a href="https://example.com/x">y</a>'.repeat(100_000));
    expect(text).toBe("y (https://example.com/x)".repeat(100_000));
  });

  it("drops many nested unclosed gmail_quote divs", () => {
    expect(htmlToText('<div class="gmail_quote">'.repeat(50_000), { dropQuotes: true })).toBe("");
  });
});
