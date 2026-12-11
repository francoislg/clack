# Spec Delta

## MODIFIED Requirements

### Requirement: Result shape
Each result SHALL carry `id`, `name`, `type` (doc, sheet, slides, form, pdf, folder, image or other), `mimeType`, `modifiedTime`, `owner`, `link` and `readable` (true for a Google Doc, Google Slides, a PDF, an image or a text file, the types `read_drive_file` opens).

#### Scenario: Mixed results
- **WHEN** a search returns a Doc, a spreadsheet and a PDF
- **THEN** the Doc and the PDF are `readable: true`, the spreadsheet is `readable: false`, and each carries its type and link
