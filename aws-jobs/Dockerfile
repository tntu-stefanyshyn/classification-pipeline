FROM python:3.15-slim


ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8
ENV PYTHONIOENCODING=utf-8
ENV PYTHONIOENCODING=utf-8

WORKDIR /app



RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       build-essential \
       gcc \
       gfortran \
       libopenblas-dev \
       liblapack-dev \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt

# CPU build of PyTorch first: the default PyPI wheel adds several GB of CUDA libraries.
RUN python -m pip install --upgrade pip setuptools wheel \
    && pip install --no-cache-dir torch==2.16.0+cpu --extra-index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r /app/requirements.txt

COPY src/ /app/src/

CMD ["python", "-u", "src/aws_jobs/compute_handler.py"]
