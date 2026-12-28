"""
Test local PDF ingestion pipeline end-to-end.
Produces output_graph.json with the knowledge graph.

Usage:
  1. Start backend: cd backend && uvicorn main:app --reload
  2. Run: python scripts/test_local_pipeline.py --file path/to/doc.pdf
  3. Graph saved to output_graph.json (or --output other.json)
"""
import requests
import time
import sys
import json
from pathlib import Path
import os
from dotenv import load_dotenv

# load .env from backend/ when run from project root or backend/
_env_path = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(_env_path)

BASE_URL = "http://localhost:8000/api"

def _read_reply(res):
    if not res.ok:
        print(f"error: the backend answered {res.status_code}: {res.text}")
        sys.exit(1)
    return res.json()


def run_test(
    pdf_path: str,
    provider: str = None,
    api_key: str = None,
    output_file: str = None,
):
    path = Path(pdf_path)
    if not path.exists():
        print(f"error: could not find {pdf_path}")
        sys.exit(1)

    if not provider or not api_key:
        print("error: LLM_PROVIDER and LLM_API_KEY required. set them in .env or pass --provider and --key")
        sys.exit(1)

    print(f"uploading {path.name} to local backend...")
    
    headers = {
        "X-User-Id": "local-test-user",
        "X-LLM-Provider": provider,
        "X-LLM-API-Key": api_key,
    }

    try:
        requested = requests.post(f"{BASE_URL}/ingest/request-upload", json={"filename": path.name}, headers=headers)
    except requests.exceptions.ConnectionError:
        print("error: is the backend running? run `uvicorn main:app` in another terminal.")
        sys.exit(1)
    upload = _read_reply(requested)

    # no api headers here: the link goes to storage, which must not see the key
    stored = requests.put(upload["upload_url"], data=path.read_bytes(), headers={"Content-Type": "application/pdf"})
    stored.raise_for_status()

    finalize = {name: upload[name] for name in ("project_id", "s3_key", "filename")}
    data = _read_reply(requests.post(f"{BASE_URL}/ingest/finalize-upload", json=finalize, headers=headers))
    job_id = data.get("job_id")
    
    if not job_id:
        print("failed to get job_id from upload:", data)
        sys.exit(1)
        
    print(f"success! job created: {job_id}")
    print("polling status...")
    
    # poll the status endpoint
    while True:
        try:
            status_res = requests.get(f"{BASE_URL}/ingest/status/{job_id}", headers=headers)
            status_res.raise_for_status()
            status_data = status_res.json()
            
            status = status_data.get("status")
            progress = status_data.get("progress", 0)
            
            # neat little progress bar
            bar_length = 30
            filled = int(bar_length * (float(progress) / 100))
            bar = '█' * filled + '-' * (bar_length - filled)
            
            sys.stdout.write(f"\r[{bar}] {progress}% | status: {status}")
            sys.stdout.flush()
            
            if status == "completed":
                print("\n\n✅ ingestion pipeline complete!")
                result = status_data.get("result", {})
                metadata = status_data.get("metadata", {})
                
                if isinstance(result, str):
                    result = json.loads(result)
                    
                timings = result.get("timings", {})
                if timings:
                    print("\n⏱️  --- pipeline timings ---")
                    for k, v in timings.items():
                        print(f"  - {k.replace('_', ' ').title()}: {v:.2f}s")
                
                if "timings" in result:
                    del result["timings"]
                    
                print("\n--- results summary ---")
                print(json.dumps(result, indent=2))
                
                # fetch and save graph json
                project_id = metadata.get("project_id")
                if project_id and output_file:
                    print(f"\nfetching graph json for project {project_id}...")
                    graph_res = requests.get(
                        f"{BASE_URL}/project/{project_id}/graph",
                        headers=headers
                    )
                    graph_res.raise_for_status()
                    graph_data = graph_res.json()
                    
                    with open(output_file, "w") as out:
                        json.dump(graph_data, out, indent=2)
                    print(f"saved full graph json to {output_file}!")
                elif output_file:
                    print(f"\ncould not find project_id, saving graph preview instead...")
                    with open(output_file, "w") as out:
                        json.dump(result.get("graph_preview", {}), out, indent=2)
                    print(f"saved graph preview to {output_file}!")
                    
                break
            elif status == "failed":
                print("\n\n❌ ingestion failed!")
                result = status_data.get("result", {})
                if isinstance(result, str):
                    result = json.loads(result)
                print(f"error details: {result.get('error')}")
                break
                
            time.sleep(1)
            
        except requests.exceptions.RequestException as e:
            print(f"\nerror checking status: {e}")
            sys.exit(1)

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Test local PDF ingestion pipeline.")
    parser.add_argument("--file", required=True, help="Path to PDF file to test.")
    parser.add_argument("--provider", default=os.getenv("LLM_PROVIDER"), help="anthropic, openai, gemini or openrouter")
    parser.add_argument("--key", default=os.getenv("LLM_API_KEY"), help="API key for that provider")
    parser.add_argument("--output", default="output_graph.json", help="Save graph JSON to file (default: output_graph.json)")
    args = parser.parse_args()

    run_test(args.file, args.provider, args.key, args.output)
