# PDF Answer Genie

My project is an AI-Powered PDF Question Answering System.

The main goal of this project is to help users quickly find information from a PDF without reading the entire document.

The user uploads a PDF file and asks a question in natural language.

First, the PDF is divided into small parts called chunks.

Then, each chunk is converted into embeddings, which are numerical representations of the text.

These embeddings are stored in ChromaDB, a vector database.

When the user asks a question, the question is also converted into an embedding.

ChromaDB compares the question embedding with the stored embeddings and retrieves the most relevant chunks from the PDF.

Finally, those relevant chunks are sent to the Llama 3.1 large language model running locally through Ollama.

Based on the retrieved information, the model generates an accurate answer.

This approach is called Retrieval-Augmented Generation, or RAG, because it first retrieves relevant information and then generates the answer.

2. Explain your project in simple words.

Writing

Imagine you have a 300-page book.

If someone asks a question about that book, reading all 300 pages every time would take a lot of time.

Instead, my system first finds the most relevant page or paragraph.

Then it reads only that information and gives the answer.

This makes the response much faster and more accurate.

That is exactly how my project works.

3. Why did you choose RAG instead of a normal chatbot?

Writing

A normal chatbot answers mainly from what it learned during training.

Sometimes it can give incorrect or made-up answers because it does not know the user's document.

With RAG, the system first searches the uploaded PDF and finds the most relevant information.

Then it generates the answer based only on that information.

Because of this, the answers are more accurate, reliable, and based on the actual document.

Another advantage is that if the PDF changes, I only need to upload the new document. I do not need to retrain the AI model.

4. What challenges did you face?

Writing

One challenge was getting the most relevant information from the PDF.

Sometimes the retrieved text was not the best match for the user's question.

To improve this, I adjusted the chunk size and overlap while splitting the PDF.

I also improved the embedding and retrieval process.

After these changes, the system returned more accurate and relevant answers.

5. Explain the project flow.

Writing

The user uploads a PDF.

The PDF is divided into smaller chunks.

Each chunk is converted into embeddings.

The embeddings are stored in ChromaDB.

The user asks a question.

The question is also converted into an embedding.

ChromaDB finds the most relevant chunks.

Those chunks are sent to the Llama 3.1 model through Ollama.

Finally, the model generates the answer and shows it to the user.

6. Explain your project in one line.

Writing

My project is an AI-powered system that allows users to upload a PDF, ask questions in natural language, retrieves the most relevant information using RAG, and generates accurate answers using the Llama 3.1 model.

⭐ Real-life example (Best answer)

Writing

Imagine you have a textbook with 500 pages.

If I ask you a question, you will not read the entire book.

You will first go to the correct chapter or page.

Then you will read only that section and answer the question.

My project works in the same way.

It first finds the most relevant part of the PDF and then uses that information to generate the answer.

This makes the system faster and more accurate than reading the whole document or guessing the answer.

These answers are simple, technically correct, and easy to explain confidently in interviews while still showing that you understand how your RAG-based PDF Question Answering System works.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://pdf-insight-ai-03.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/451d02b7-f816-481d-8d6e-37de54a9cbb2).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
